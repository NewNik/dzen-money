// Telegram-бот: смена категории операций скрипта. Логика кнопок — в core/tg/category.
// Обновления забираются опросом getUpdates по таймеру раз в минуту (без веб-приложения): см. kb/decisions/0004.
import {
  allKeyboard,
  applyTag,
  decodeAction,
  direction,
  findById,
  groupKeyboard,
  HELP,
  lastKeyboard,
  notEditable,
  parseUpdate,
  recentScriptOps,
  tagLabel,
  topKeyboard,
  topTags,
  txnTitle,
  type Incoming,
  type Keyboard,
  type ZenTag,
} from '../core/tg/category';
import type { ZenTransaction } from '../core/types';
import {
  fullFetchRequest,
  missingAfterWrite,
  readFullTransactions,
  readMeta,
  readTags,
  recentFetchRequest,
  writeRequest,
  type ZenMeta,
} from '../core/zen/diff';
import { isWriteMode, tgCall, tgSend, zenDiff } from './http';

type Props = GoogleAppsScript.Properties.Properties;

/** Окно недавних изменений: обычно операция в нём, тогда полная выгрузка (~2,5 МБ) не нужна. */
const RECENT_DAYS = 30;

interface ZenView {
  meta: ZenMeta;
  tags: ZenTag[];
  txns: ZenTransaction[];
  txn?: ZenTransaction;
  /** Код валюты операции. */
  currency: (t: ZenTransaction) => string;
}

/** Данные Дзен-мани для операции: сначала недавние изменения, если операции там нет — полная выгрузка. */
function loadZen(token: string, txnId?: string): ZenView {
  const now = Math.floor(Date.now() / 1000);
  let resp = zenDiff(token, recentFetchRequest(now, RECENT_DAYS));
  let txns = readFullTransactions(resp);
  if (txnId && !findById(txns, txnId)) {
    resp = zenDiff(token, fullFetchRequest(now));
    txns = readFullTransactions(resp);
  }
  const meta = readMeta(resp);
  const codes = new Map(Object.entries(meta.instruments).map(([code, id]) => [id, code]));
  return {
    meta,
    tags: readTags(resp),
    txns,
    txn: txnId ? findById(txns, txnId) : undefined,
    currency: (t) => codes.get(direction(t) === 'income' ? t.incomeInstrument : t.outcomeInstrument) ?? '',
  };
}

const answer = (props: Props, queryId: string, text?: string): void => {
  tgCall(props, 'answerCallbackQuery', { callback_query_id: queryId, ...(text ? { text } : {}) });
};
const editText = (props: Props, chatId: string, messageId: number, text: string, keyboard?: Keyboard): void => {
  tgCall(props, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  });
};
const editKeyboard = (props: Props, chatId: string, messageId: number, keyboard: Keyboard): void => {
  tgCall(props, 'editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: keyboard } });
};

function handleCommand(props: Props, token: string, command: string): void {
  if (command !== '/last') {
    tgSend(props, HELP);
    return;
  }
  const z = loadZen(token);
  const ops = recentScriptOps(z.txns);
  if (!ops.length) {
    tgSend(props, `За ${RECENT_DAYS} дн. операций скрипта не найдено.`);
    return;
  }
  const lines = ops.map((t, i) => `${i + 1}. ${txnTitle(t, z.currency(t), z.tags)}`);
  tgSend(props, ['Последние операции скрипта:', ...lines].join('\n'), lastKeyboard(ops, z.currency));
}

function handleCallback(props: Props, token: string, q: Extract<Incoming, { type: 'callback' }>): void {
  const a = decodeAction(q.data);
  if (!a) {
    answer(props, q.queryId, 'Кнопка устарела');
    return;
  }
  if (a.kind === 'cancel') {
    answer(props, q.queryId);
    editText(props, q.chatId, q.messageId, 'Категория не изменена.');
    return;
  }
  const z = loadZen(token, a.txn);
  const t = z.txn;
  if (!t) {
    answer(props, q.queryId, 'Операция не найдена в Дзен-мани');
    return;
  }
  const no = notEditable(t);
  if (no) {
    answer(props, q.queryId, no);
    return;
  }
  const dir = direction(t);
  const current = t.tag?.[0];
  const top = (): Keyboard => topKeyboard(t.id, topTags(z.txns, dir, z.tags), z.tags, current);
  const title = (x: ZenTransaction): string => txnTitle(x, z.currency(x), z.tags);

  switch (a.kind) {
    case 'open':
      answer(props, q.queryId);
      tgSend(props, `Категория для ${title(t)}`, top());
      return;
    case 'top':
      answer(props, q.queryId);
      editKeyboard(props, q.chatId, q.messageId, top());
      return;
    case 'all':
      answer(props, q.queryId);
      editKeyboard(props, q.chatId, q.messageId, allKeyboard(t.id, z.tags, dir, current));
      return;
    case 'group':
      answer(props, q.queryId);
      editKeyboard(props, q.chatId, q.messageId, groupKeyboard(t.id, a.parent, z.tags, dir, current));
      return;
    case 'set':
      break;
  }

  const now = Math.floor(Date.now() / 1000);
  const r = applyTag(t, a.tag, z.tags, now);
  const chosen = a.tag ? findById(z.tags, a.tag) : undefined;
  const name = chosen ? tagLabel(chosen, z.tags) : 'без категории';
  if (r.status === 'refused') {
    answer(props, q.queryId, r.reason);
    return;
  }
  if (r.status === 'same') {
    answer(props, q.queryId, 'Категория уже такая');
    editText(props, q.chatId, q.messageId, `✅ ${title(t)}`);
    return;
  }
  if (!isWriteMode(props)) {
    console.log(`[bot] dry-run: операция ${t.id} → ${name}`);
    answer(props, q.queryId, 'dry-run: не записано');
    editText(props, q.chatId, q.messageId, `🧪 dry-run, не записано: ${title(t)} → ${name}`);
    return;
  }
  const resp = zenDiff(token, writeRequest(z.meta.serverTimestamp, [r.txn], now));
  if (missingAfterWrite(resp, [r.txn.id]).length) {
    console.error(`[bot] операция ${t.id}: Дзен-мани не подтвердил правку`);
    answer(props, q.queryId, 'Дзен-мани не подтвердил правку — попробуйте ещё раз');
    return;
  }
  console.log(`[bot] операция ${t.id}: категория → ${name}`);
  answer(props, q.queryId, 'Готово');
  editText(props, q.chatId, q.messageId, `✅ ${title(r.txn)}`);
}

/**
 * Таймер раз в минуту: забирает нажатия и команды из Telegram и отвечает на них.
 * Без TG_TOKEN / TG_CHAT_ID ничего не делает. Отвечает только в чате TG_CHAT_ID.
 */
export function tgPoll(): void {
  const props = PropertiesService.getScriptProperties();
  const chat = props.getProperty('TG_CHAT_ID');
  if (!props.getProperty('TG_TOKEN') || !chat) return;
  // Пустой опрос — без блокировки, чтобы не мешать run. Offset не сдвинут, пока обновления не обработаны.
  const offset = Number(props.getProperty('TG_OFFSET') ?? '0');
  const updates = tgCall(props, 'getUpdates', { offset, timeout: 0, allowed_updates: ['message', 'callback_query'] }) as
    | { update_id: number }[]
    | null;
  if (!updates?.length) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30_000)) return; // run пишет в Дзен-мани — заберём в следующую минуту
  try {
    if (Number(props.getProperty('TG_OFFSET') ?? '0') !== offset) return; // параллельный tgPoll уже забрал
    // Сдвигаем offset до обработки: сбой не должен зациклить одно и то же нажатие. Нажать можно ещё раз.
    props.setProperty('TG_OFFSET', String(updates[updates.length - 1]!.update_id + 1));
    const token = props.getProperty('ZEN_TOKEN');
    for (const u of updates) {
      const inc = parseUpdate(u);
      if (!inc) continue;
      if (inc.chatId !== chat) {
        console.log(`[bot] чужой чат ${inc.chatId} — пропуск`);
        if (inc.type === 'callback') answer(props, inc.queryId, 'Нет доступа');
        continue;
      }
      try {
        if (!token) {
          if (inc.type === 'callback') answer(props, inc.queryId, 'Не задано свойство ZEN_TOKEN');
          continue;
        }
        if (inc.type === 'command') handleCommand(props, token, inc.command);
        else handleCallback(props, token, inc);
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        console.error(`[bot] ${e instanceof Error ? e.stack : text}`);
        if (inc.type === 'callback') answer(props, inc.queryId, `Ошибка: ${text.slice(0, 150)}`);
      }
    }
  } finally {
    lock.releaseLock();
  }
}
