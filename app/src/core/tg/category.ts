// Смена категории операции из Telegram: кнопки, разбор нажатий, правка операции. Без сети и GAS API.
// Решение — kb/decisions/0004-telegram-category.md.
//
// Поток: под сообщением о записи — кнопка «✏️» → бот присылает частые категории → «Все категории…» →
// группа → категория. Нажатие «категория» правит операцию в Дзен-мани (тот же id, новый `tag`, `changed`).
// Правка через бота — то же, что правка в приложении: динамические правила учатся и на ней.
import { fmtAmount, fmtDay } from '../notify';
import type { ParsedBankTxn, ZenTransaction } from '../types';
import { isScriptOp } from '../zen/evidence';

/** Категория Дзен-мани (поля, которые нужны боту). */
export interface ZenTag {
  id: string;
  title: string;
  parent?: string | null;
  /** false — категория скрыта для доходов. */
  showIncome?: boolean;
  /** false — категория скрыта для расходов. */
  showOutcome?: boolean;
}

export interface Button {
  text: string;
  callback_data: string;
}
export type Keyboard = Button[][];

// --- компактные id ---
// callback_data в Telegram — не больше 64 байт, а два UUID занимают 72. UUID → 22 символа base64url.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

/** UUID → 22 символа или null, если это не UUID. */
export function packId(uuid: string): string | null {
  if (!UUID_RE.test(uuid)) return null;
  const hex = uuid.replace(/-/g, '').toLowerCase();
  // 128 бит = 21 группа по 6 бит + 2 бита в конце.
  let bits = '';
  for (const h of hex) bits += parseInt(h, 16).toString(2).padStart(4, '0');
  bits += '0000';
  let out = '';
  for (let i = 0; i < bits.length; i += 6) out += B64[parseInt(bits.slice(i, i + 6), 2)];
  return out;
}

/** 22 символа → UUID в нижнем регистре или null. */
export function unpackId(s: string): string | null {
  if (!/^[A-Za-z0-9_-]{22}$/.test(s)) return null;
  let bits = '';
  for (const c of s) bits += B64.indexOf(c).toString(2).padStart(6, '0');
  if (!bits.endsWith('0000')) return null;
  let hex = '';
  for (let i = 0; i < 128; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// --- нажатия ---

export type Action =
  /** Открыть выбор новым сообщением: частые категории. */
  | { kind: 'open'; txn: string }
  /** Вернуться к частым категориям в том же сообщении. */
  | { kind: 'top'; txn: string }
  /** Все категории верхнего уровня. */
  | { kind: 'all'; txn: string }
  /** Подкатегории группы. */
  | { kind: 'group'; txn: string; parent: string }
  /** Поставить категорию (`null` — убрать). */
  | { kind: 'set'; txn: string; tag: string | null }
  | { kind: 'cancel' };

/** Действие → callback_data. null, если id не UUID (кнопку не показываем). */
export function encodeAction(a: Action): string | null {
  if (a.kind === 'cancel') return 'x';
  const t = packId(a.txn);
  if (!t) return null;
  if (a.kind === 'open') return 'o' + t;
  if (a.kind === 'top') return 't' + t;
  if (a.kind === 'all') return 'a' + t;
  if (a.kind === 'set' && a.tag === null) return 'n' + t;
  const second = packId(a.kind === 'group' ? a.parent : a.tag!);
  return second ? (a.kind === 'group' ? 'g' : 's') + t + second : null;
}

export function decodeAction(data: string): Action | null {
  if (data === 'x') return { kind: 'cancel' };
  const op = data[0];
  const txn = unpackId(data.slice(1, 23));
  if (!txn) return null;
  const rest = data.slice(23);
  if (op === 'o' && !rest) return { kind: 'open', txn };
  if (op === 't' && !rest) return { kind: 'top', txn };
  if (op === 'a' && !rest) return { kind: 'all', txn };
  if (op === 'n' && !rest) return { kind: 'set', txn, tag: null };
  const second = unpackId(rest);
  if (!second) return null;
  if (op === 'g') return { kind: 'group', txn, parent: second };
  if (op === 's') return { kind: 'set', txn, tag: second };
  return null;
}

const btn = (text: string, a: Action): Button | null => {
  const data = encodeAction(a);
  return data ? { text, callback_data: data } : null;
};
const rows = (buttons: (Button | null)[], perRow: number): Keyboard => {
  const ok = buttons.filter((b): b is Button => b !== null);
  const out: Keyboard = [];
  for (let i = 0; i < ok.length; i += perRow) out.push(ok.slice(i, i + perRow));
  return out;
};

// --- кнопки под сообщением о записи ---

const SIGN = (t: Pick<ParsedBankTxn, 'kind'>): string => (t.kind === 'income' ? '+' : '−');

/** `✏️ 07.11 −74 000 VND`. */
export const editButtonText = (t: Pick<ParsedBankTxn, 'kind' | 'dateLocal' | 'amount' | 'currency'>): string =>
  `✏️ ${fmtDay(t.dateLocal)} ${SIGN(t)}${fmtAmount(t.amount)} ${t.currency}`;

/** Предел кнопок под одним сообщением: больше — уже не помогает, а мешает. */
export const MAX_EDIT_BUTTONS = 10;

/** Кнопки «✏️» по одной в строке. Переводы между своими счетами без категории — кнопок нет. */
export function editKeyboard(items: readonly { zenId: string; txn: ParsedBankTxn }[]): Keyboard | null {
  const buttons = items
    .filter((i) => i.txn.kind === 'expense' || i.txn.kind === 'income')
    .slice(0, MAX_EDIT_BUTTONS)
    .map((i) => btn(editButtonText(i.txn), { kind: 'open', txn: i.zenId }));
  const kb = rows(buttons, 1);
  return kb.length ? kb : null;
}

// --- операции ---

export type Direction = 'expense' | 'income' | 'transfer';

export function direction(t: ZenTransaction): Direction {
  if (t.outcomeAccount !== t.incomeAccount && t.income > 0 && t.outcome > 0) return 'transfer';
  return t.income > 0 && t.outcome === 0 ? 'income' : 'expense';
}

/** Поиск по id без учёта регистра: id из кнопки восстанавливается в нижнем регистре. */
export const findById = <T extends { id: string }>(list: readonly T[], id: string): T | undefined =>
  list.find((x) => x.id.toLowerCase() === id.toLowerCase());

/** Категории, которые Дзен-мани показывает для этого направления. */
export function visibleTags(tags: readonly ZenTag[], dir: Direction): ZenTag[] {
  return tags.filter((t) => (dir === 'income' ? t.showIncome !== false : t.showOutcome !== false));
}

/** Полное название: `Еда / Кафе`. */
export function tagLabel(tag: ZenTag, tags: readonly ZenTag[]): string {
  const p = tag.parent ? findById(tags, tag.parent) : undefined;
  return p ? `${p.title.trim()} / ${tag.title.trim()}` : tag.title.trim();
}

/** Частые категории по последним `window` операциям того же направления: сначала чаще, при равенстве — свежее. */
export function topTags(
  txns: readonly ZenTransaction[],
  dir: Direction,
  tags: readonly ZenTag[],
  limit = 8,
  window = 300,
): ZenTag[] {
  const allowed = new Map(visibleTags(tags, dir).map((t) => [t.id, t]));
  const recent = txns
    .filter((t) => !t.deleted && t.tag?.length && direction(t) === dir)
    .sort((a, b) => (a.date === b.date ? b.created - a.created : a.date < b.date ? 1 : -1))
    .slice(0, window);
  const stat = new Map<string, { n: number; order: number }>();
  recent.forEach((t, i) => {
    const id = t.tag![0]!;
    if (!allowed.has(id)) return;
    const s = stat.get(id) ?? { n: 0, order: i };
    s.n++;
    stat.set(id, s);
  });
  return [...stat.entries()]
    .sort(([, a], [, b]) => b.n - a.n || a.order - b.order)
    .slice(0, limit)
    .map(([id]) => allowed.get(id)!);
}

const byTitle = (a: ZenTag, b: ZenTag): number => a.title.trim().localeCompare(b.title.trim(), 'ru');
/** Отметка текущей категории. */
const mark = (t: ZenTag, current: string | undefined): string => (current && t.id.toLowerCase() === current.toLowerCase() ? '• ' : '');

/** Первый экран: частые категории, «Все категории…», «Без категории», «Отмена». */
export function topKeyboard(txnId: string, top: readonly ZenTag[], tags: readonly ZenTag[], current?: string): Keyboard {
  return [
    ...rows(top.map((t) => btn(mark(t, current) + tagLabel(t, tags), { kind: 'set', txn: txnId, tag: t.id })), 2),
    ...rows([btn('Все категории…', { kind: 'all', txn: txnId }), btn('Без категории', { kind: 'set', txn: txnId, tag: null })], 2),
    ...rows([btn('Отмена', { kind: 'cancel' })], 1),
  ];
}

/** Лимит Telegram — 100 кнопок на сообщение; оставляем место под служебные. */
const MAX_TAG_BUTTONS = 96;

/** Категории верхнего уровня; у группы с подкатегориями — «›» и переход внутрь. */
export function allKeyboard(txnId: string, tags: readonly ZenTag[], dir: Direction, current?: string): Keyboard {
  const vis = visibleTags(tags, dir);
  const ids = new Set(vis.map((t) => t.id));
  const roots = vis.filter((t) => !t.parent || !ids.has(t.parent)).sort(byTitle).slice(0, MAX_TAG_BUTTONS);
  const hasKids = (t: ZenTag): boolean => vis.some((c) => c.parent === t.id);
  return [
    ...rows(
      roots.map((t) =>
        hasKids(t)
          ? btn(`${mark(t, current)}${t.title.trim()} ›`, { kind: 'group', txn: txnId, parent: t.id })
          : btn(mark(t, current) + t.title.trim(), { kind: 'set', txn: txnId, tag: t.id }),
      ),
      2,
    ),
    ...rows([btn('‹ Частые', { kind: 'top', txn: txnId }), btn('Отмена', { kind: 'cancel' })], 2),
  ];
}

/** Подкатегории группы; первая кнопка — сама группа. */
export function groupKeyboard(txnId: string, parentId: string, tags: readonly ZenTag[], dir: Direction, current?: string): Keyboard {
  const vis = visibleTags(tags, dir);
  const parent = findById(vis, parentId);
  if (!parent) return allKeyboard(txnId, tags, dir, current);
  const kids = vis.filter((t) => t.parent === parent.id).sort(byTitle).slice(0, MAX_TAG_BUTTONS - 1);
  return [
    ...rows([btn(`${mark(parent, current)}${parent.title.trim()} (вся группа)`, { kind: 'set', txn: txnId, tag: parent.id })], 1),
    ...rows(kids.map((t) => btn(mark(t, current) + t.title.trim(), { kind: 'set', txn: txnId, tag: t.id })), 2),
    ...rows([btn('‹ Все категории', { kind: 'all', txn: txnId }), btn('Отмена', { kind: 'cancel' })], 2),
  ];
}

/** `07.11 −74 000 VND · сейчас: Еда / Кафе`. Без получателя: в Telegram не пишем имён. */
export function txnTitle(t: ZenTransaction, currency: string, tags: readonly ZenTag[]): string {
  const dir = direction(t);
  const amount = dir === 'income' ? `+${fmtAmount(t.income)}` : `−${fmtAmount(t.outcome)}`;
  const date = `${t.date.slice(8, 10)}.${t.date.slice(5, 7)}`;
  const cur = t.tag?.[0] ? findById(tags, t.tag[0]) : undefined;
  return `${date} ${amount} ${currency} · сейчас: ${cur ? tagLabel(cur, tags) : 'без категории'}`;
}

/** Почему категорию операции нельзя менять из бота, или null, если можно. */
export function notEditable(t: ZenTransaction): string | null {
  if (t.deleted) return 'операция удалена в Дзен-мани';
  if (!isScriptOp(t)) return 'операция внесена не скриптом — меняйте в приложении';
  if (direction(t) === 'transfer') return 'перевод между своими счетами — без категории';
  return null;
}

export type ApplyResult =
  | { status: 'changed'; txn: ZenTransaction }
  /** Категория уже такая — писать нечего. */
  | { status: 'same' }
  | { status: 'refused'; reason: string };

/**
 * Новая категория для операции. Правятся только живые операции скрипта (`[vcb:…]`, не комиссия) и не переводы:
 * ручные операции бот не трогает, как и сверка с чеками.
 */
export function applyTag(t: ZenTransaction, tagId: string | null, tags: readonly ZenTag[], now: number): ApplyResult {
  const no = notEditable(t);
  if (no) return { status: 'refused', reason: no };
  let tag: string | null = null;
  if (tagId !== null) {
    const found = findById(tags, tagId);
    if (!found) return { status: 'refused', reason: 'такой категории больше нет' };
    tag = found.id;
  }
  if ((t.tag?.[0] ?? null) === tag && (t.tag?.length ?? 0) <= 1) return { status: 'same' };
  return { status: 'changed', txn: { ...t, tag: tag === null ? null : [tag], changed: now } };
}

/** Последние операции скрипта (по времени создания) — для команды /last. */
export function recentScriptOps(txns: readonly ZenTransaction[], n = 5): ZenTransaction[] {
  return txns
    .filter((t) => !t.deleted && isScriptOp(t) && direction(t) !== 'transfer')
    .sort((a, b) => b.created - a.created)
    .slice(0, n);
}

/** Кнопки «✏️» для операций Дзен-мани (команда /last). */
export function lastKeyboard(txns: readonly ZenTransaction[], currency: (t: ZenTransaction) => string): Keyboard | null {
  const kb = rows(
    txns.map((t) => {
      const dir = direction(t);
      const amount = dir === 'income' ? `+${fmtAmount(t.income)}` : `−${fmtAmount(t.outcome)}`;
      return btn(`✏️ ${t.date.slice(8, 10)}.${t.date.slice(5, 7)} ${amount} ${currency(t)}`, { kind: 'open', txn: t.id });
    }),
    1,
  );
  return kb.length ? kb : null;
}

// --- входящие обновления Telegram ---

export type Incoming =
  | { type: 'callback'; queryId: string; chatId: string; messageId: number; data: string }
  | { type: 'command'; chatId: string; command: string };

interface RawUpdate {
  update_id: number;
  message?: { chat?: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat?: { id: number } } };
}

/** Обновление getUpdates → то, что бот умеет обработать, или null. */
export function parseUpdate(u: unknown): Incoming | null {
  const r = u as RawUpdate;
  const cq = r.callback_query;
  if (cq?.message?.chat && cq.data) {
    return { type: 'callback', queryId: cq.id, chatId: String(cq.message.chat.id), messageId: cq.message.message_id, data: cq.data };
  }
  const text = r.message?.text?.trim();
  if (r.message?.chat && text?.startsWith('/')) {
    // `/last@my_bot 3` → `/last`
    return { type: 'command', chatId: String(r.message.chat.id), command: text.split(/\s+/)[0]!.split('@')[0]!.toLowerCase() };
  }
  return null;
}

export const HELP = [
  'Смена категории операций, записанных скриптом:',
  '• кнопка ✏️ под сообщением о записи;',
  '• /last — последние 5 операций с кнопками.',
  'Правка через бота — как правка в приложении: следующие такие же операции получат ту же категорию.',
].join('\n');
