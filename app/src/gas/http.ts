// HTTP-вызовы из Apps Script: Дзен-мани и Telegram. Общие для main.ts и bot.ts.
import { truncate } from '../core/notify';
import type { Keyboard } from '../core/tg/category';
import type { ZenDiffRequest } from '../core/types';
import { ZEN_DIFF_URL } from '../core/zen/diff';

type Props = GoogleAppsScript.Properties.Properties;

export const isWriteMode = (props: Props): boolean => (props.getProperty('MODE') ?? '').trim().toLowerCase() === 'write';

/** POST /v8/diff/. Ответ не 200 — исключение. */
export function zenDiff(token: string, body: ZenDiffRequest): unknown {
  if ('deletion' in body) throw new Error('deletion в Дзен-мани не отправляем');
  const r = UrlFetchApp.fetch(ZEN_DIFF_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  const code = r.getResponseCode();
  if (code === 401) throw new Error('Дзен-мани: 401 — токен ZEN_TOKEN недействителен');
  if (code !== 200) throw new Error(`Дзен-мани: HTTP ${code} ${r.getContentText().slice(0, 200)}`);
  return JSON.parse(r.getContentText());
}

/** Метод Bot API. Без TG_TOKEN или при ошибке — null (ошибка в журнале); сбой Telegram не ломает запуск. */
export function tgCall(props: Props, method: string, payload: object): unknown {
  const token = props.getProperty('TG_TOKEN');
  if (!token) return null;
  try {
    const r = UrlFetchApp.fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    if (r.getResponseCode() !== 200) {
      console.error(`Telegram ${method}: HTTP ${r.getResponseCode()} ${r.getContentText().slice(0, 200)}`);
      return null;
    }
    return (JSON.parse(r.getContentText()) as { result?: unknown }).result ?? null;
  } catch (e) {
    console.error(`Telegram ${method}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Отправить сообщение в TG_CHAT_ID (можно с кнопками). Без TG_TOKEN / TG_CHAT_ID — тихо пропустить. */
export function tgSend(props: Props, text: string, keyboard?: Keyboard | null): boolean {
  const chat = props.getProperty('TG_CHAT_ID');
  if (!chat) return false;
  return (
    tgCall(props, 'sendMessage', {
      chat_id: chat,
      text: truncate(text),
      disable_web_page_preview: true,
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    }) !== null
  );
}
