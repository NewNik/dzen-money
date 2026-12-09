import { describe, expect, it } from 'vitest';
import {
  allKeyboard,
  applyTag,
  decodeAction,
  direction,
  editKeyboard,
  encodeAction,
  groupKeyboard,
  packId,
  parseUpdate,
  recentScriptOps,
  topKeyboard,
  topTags,
  txnTitle,
  unpackId,
  type Action,
  type Keyboard,
  type ZenTag,
} from '../src/core/tg/category';
import type { ParsedBankTxn, ZenTransaction } from '../src/core/types';

const ACC = '11111111-1111-4111-8111-111111111111';
const ACC2 = '22222222-2222-4222-8222-222222222222';
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const TAGS: ZenTag[] = [
  { id: id(101), title: 'Еда', parent: null },
  { id: id(102), title: 'Кафе', parent: id(101) },
  { id: id(103), title: 'Продукты', parent: id(101) },
  { id: id(104), title: 'Коммуналка', parent: null },
  { id: id(105), title: 'Зарплата', parent: null, showOutcome: false },
  { id: id(106), title: 'Такси', parent: null, showIncome: false },
];

const z = (over: Partial<ZenTransaction> = {}): ZenTransaction => ({
  id: id(1),
  changed: 1000,
  created: 1000,
  user: 1,
  deleted: false,
  hold: null,
  incomeInstrument: 1,
  incomeAccount: ACC,
  income: 0,
  outcomeInstrument: 1,
  outcomeAccount: ACC,
  outcome: 74000,
  tag: null,
  merchant: null,
  payee: 'SECRET NAME',
  originalPayee: 'SECRET NAME',
  comment: 'тест [vcb:5001]',
  date: '2026-11-08',
  reminderMarker: null,
  opIncome: null,
  opIncomeInstrument: null,
  opOutcome: null,
  opOutcomeInstrument: null,
  latitude: null,
  longitude: null,
  incomeBankID: null,
  outcomeBankID: null,
  qrCode: null,
  source: null,
  viewed: false,
  ...over,
});

const p = (over: Partial<ParsedBankTxn> = {}): ParsedBankTxn => ({
  source: 'vcb-email',
  emailType: 'transfer_receipt',
  gmailMessageId: 'm1',
  orderNumber: '5001',
  occurredAtLocal: '2026-11-08T10:57:00+07:00',
  dateLocal: '2026-11-08',
  amount: 74000,
  currency: 'VND',
  feeAmount: 0,
  kind: 'expense',
  auth: { dkim: true, spf: true, dmarc: true },
  ...over,
});

const texts = (kb: Keyboard): string[] => kb.flat().map((b) => b.text);
const actions = (kb: Keyboard): (Action | null)[] => kb.flat().map((b) => decodeAction(b.callback_data));

describe('packId / unpackId', () => {
  it('UUID ↔ 22 символа без потерь', () => {
    for (const u of [id(1), 'f47ac10b-58cc-4372-a567-0e02b2c3d479', 'ffffffff-ffff-ffff-ffff-ffffffffffff']) {
      const s = packId(u)!;
      expect(s).toHaveLength(22);
      expect(unpackId(s)).toBe(u);
    }
  });
  it('верхний регистр → нижний', () => {
    expect(unpackId(packId('F47AC10B-58CC-4372-A567-0E02B2C3D479')!)).toBe('f47ac10b-58cc-4372-a567-0e02b2c3d479');
  });
  it('не UUID — null', () => {
    expect(packId('123')).toBeNull();
    expect(unpackId('short')).toBeNull();
    expect(unpackId('A'.repeat(21) + 'B')).toBeNull(); // хвостовые биты не нули
  });
});

describe('encodeAction / decodeAction', () => {
  const cases: Action[] = [
    { kind: 'open', txn: id(1) },
    { kind: 'top', txn: id(1) },
    { kind: 'all', txn: id(1) },
    { kind: 'group', txn: id(1), parent: id(101) },
    { kind: 'set', txn: id(1), tag: id(102) },
    { kind: 'set', txn: id(1), tag: null },
    { kind: 'cancel' },
  ];
  it.each(cases)('%o туда и обратно, не длиннее 64 байт', (a) => {
    const data = encodeAction(a)!;
    expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(64);
    expect(decodeAction(data)).toEqual(a);
  });
  it('мусор — null', () => {
    expect(decodeAction('')).toBeNull();
    expect(decodeAction('zAAAAAAAAAAAAAAAAAAAAAA')).toBeNull();
    expect(decodeAction('o' + packId(id(1)) + 'лишнее')).toBeNull();
  });
  it('id не UUID — кнопки нет', () => {
    expect(encodeAction({ kind: 'open', txn: 'abc' })).toBeNull();
  });
});

describe('editKeyboard', () => {
  it('кнопка на расход и доход, перевод без кнопки', () => {
    const kb = editKeyboard([
      { zenId: id(1), txn: p() },
      { zenId: id(2), txn: p({ kind: 'income', amount: 1500000, dateLocal: '2026-11-09' }) },
      { zenId: id(3), txn: p({ kind: 'transfer' }) },
    ])!;
    expect(texts(kb)).toEqual(['✏️ 08.11 −74 000 VND', '✏️ 09.11 +1 500 000 VND']);
    expect(actions(kb)).toEqual([
      { kind: 'open', txn: id(1) },
      { kind: 'open', txn: id(2) },
    ]);
  });
  it('нечего показать — null', () => {
    expect(editKeyboard([])).toBeNull();
  });
});

describe('direction', () => {
  it('расход, доход, перевод', () => {
    expect(direction(z())).toBe('expense');
    expect(direction(z({ income: 5, outcome: 0 }))).toBe('income');
    expect(direction(z({ income: 5, outcome: 5, incomeAccount: ACC2 }))).toBe('transfer');
  });
});

describe('topTags', () => {
  const txns = [
    z({ id: id(11), tag: [id(102)], date: '2026-11-01' }),
    z({ id: id(12), tag: [id(102)], date: '2026-11-02' }),
    z({ id: id(13), tag: [id(104)], date: '2026-11-05' }),
    z({ id: id(14), tag: [id(103)], date: '2026-11-03' }),
    z({ id: id(15), tag: [id(105)], income: 10, outcome: 0 }), // доход
    z({ id: id(16), tag: [id(104)], deleted: true }),
  ];
  it('чаще — выше, при равенстве свежее', () => {
    expect(topTags(txns, 'expense', TAGS).map((t) => t.title)).toEqual(['Кафе', 'Коммуналка', 'Продукты']);
  });
  it('по направлению', () => {
    expect(topTags(txns, 'income', TAGS).map((t) => t.title)).toEqual(['Зарплата']);
  });
  it('лимит', () => {
    expect(topTags(txns, 'expense', TAGS, 1).map((t) => t.title)).toEqual(['Кафе']);
  });
});

describe('клавиатуры', () => {
  it('частые: полное название, текущая отмечена, служебные кнопки', () => {
    const kb = topKeyboard(id(1), [TAGS[1]!, TAGS[3]!], TAGS, id(102));
    expect(texts(kb)).toEqual(['• Еда / Кафе', 'Коммуналка', 'Все категории…', 'Без категории', 'Отмена']);
    expect(actions(kb)).toEqual([
      { kind: 'set', txn: id(1), tag: id(102) },
      { kind: 'set', txn: id(1), tag: id(104) },
      { kind: 'all', txn: id(1) },
      { kind: 'set', txn: id(1), tag: null },
      { kind: 'cancel' },
    ]);
  });
  it('все: группа с «›», скрытые для расходов не видны, по алфавиту', () => {
    const kb = allKeyboard(id(1), TAGS, 'expense');
    expect(texts(kb)).toEqual(['Еда ›', 'Коммуналка', 'Такси', '‹ Частые', 'Отмена']);
    expect(actions(kb)[0]).toEqual({ kind: 'group', txn: id(1), parent: id(101) });
    expect(actions(kb)[3]).toEqual({ kind: 'top', txn: id(1) });
  });
  it('группа: сама группа и подкатегории', () => {
    const kb = groupKeyboard(id(1), id(101), TAGS, 'expense', id(103));
    expect(texts(kb)).toEqual(['Еда (вся группа)', 'Кафе', '• Продукты', '‹ Все категории', 'Отмена']);
  });
  it('неизвестная группа — список всех', () => {
    expect(texts(groupKeyboard(id(1), id(999), TAGS, 'expense'))[0]).toBe('Еда ›');
  });
});

describe('txnTitle', () => {
  it('без имён, с текущей категорией', () => {
    const s = txnTitle(z({ tag: [id(102)] }), 'VND', TAGS);
    expect(s).toBe('08.11 −74 000 VND · сейчас: Еда / Кафе');
    expect(s).not.toContain('SECRET');
    expect(txnTitle(z({ income: 5000, outcome: 0 }), 'VND', TAGS)).toBe('08.11 +5 000 VND · сейчас: без категории');
  });
});

describe('applyTag', () => {
  it('новая категория и changed', () => {
    const r = applyTag(z({ tag: [id(103)] }), id(102), TAGS, 5000);
    expect(r).toEqual({ status: 'changed', txn: z({ tag: [id(102)], changed: 5000 }) });
  });
  it('id категории из кнопки в нижнем регистре — берётся настоящий', () => {
    const tags = [{ id: 'AAAAAAAA-0000-4000-8000-000000000001', title: 'X' }];
    const r = applyTag(z(), 'aaaaaaaa-0000-4000-8000-000000000001', tags, 5000);
    expect(r.status === 'changed' && r.txn.tag).toEqual(['AAAAAAAA-0000-4000-8000-000000000001']);
  });
  it('убрать категорию', () => {
    const r = applyTag(z({ tag: [id(102)] }), null, TAGS, 5000);
    expect(r.status === 'changed' && r.txn.tag).toBeNull();
  });
  it('та же категория — ничего не пишем', () => {
    expect(applyTag(z({ tag: [id(102)] }), id(102), TAGS, 5000)).toEqual({ status: 'same' });
    expect(applyTag(z(), null, TAGS, 5000)).toEqual({ status: 'same' });
  });
  it('отказ: ручная, комиссия, удалённая, перевод, нет категории', () => {
    const refused = (t: ZenTransaction, tag: string | null = id(102)) => applyTag(t, tag, TAGS, 5000).status;
    expect(refused(z({ comment: null }))).toBe('refused');
    expect(refused(z({ comment: '[vcb:5001:fee]' }))).toBe('refused');
    expect(refused(z({ deleted: true }))).toBe('refused');
    expect(refused(z({ income: 74000, incomeAccount: ACC2 }))).toBe('refused');
    expect(refused(z(), id(999))).toBe('refused');
  });
});

describe('recentScriptOps', () => {
  it('только живые операции скрипта, свежие первыми', () => {
    const txns = [
      z({ id: id(1), created: 100 }),
      z({ id: id(2), created: 300 }),
      z({ id: id(3), created: 400, comment: null }),
      z({ id: id(4), created: 500, deleted: true }),
      z({ id: id(5), created: 200, comment: '[vcb:1:fee]' }),
    ];
    expect(recentScriptOps(txns).map((t) => t.id)).toEqual([id(2), id(1)]);
  });
});

describe('parseUpdate', () => {
  it('нажатие кнопки', () => {
    expect(parseUpdate({ update_id: 1, callback_query: { id: 'q', data: 'x', message: { message_id: 7, chat: { id: 42 } } } })).toEqual({
      type: 'callback',
      queryId: 'q',
      chatId: '42',
      messageId: 7,
      data: 'x',
    });
  });
  it('команда с именем бота', () => {
    expect(parseUpdate({ update_id: 1, message: { chat: { id: 42 }, text: '/Last@my_bot 3' } })).toEqual({
      type: 'command',
      chatId: '42',
      command: '/last',
    });
  });
  it('обычный текст и прочее — null', () => {
    expect(parseUpdate({ update_id: 1, message: { chat: { id: 42 }, text: 'привет' } })).toBeNull();
    expect(parseUpdate({ update_id: 1 })).toBeNull();
  });
});
