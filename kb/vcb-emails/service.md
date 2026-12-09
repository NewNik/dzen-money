# Служебные письма VCB (без операции)

Тот же отправитель `VCBDigibank@info.vietcombank.com.vn`, та же подпись DKIM, но операции в письме нет. Раньше такие письма уходили в `zen/unparsed` с причиной `нет полей: dateTime, orderNumber, amount, chargeAmount` и давали алерт «не разобрано».

## Смена пароля (образец от 27.11.2026)
- Тема: `Đổi mật khẩu VCB Digibank/VCB Digibank password change`.
- Тело: двуязычный текст «Quý khách đã thực hiện đổi mật khẩu dịch vụ VCB Digibank thành công» / «your VCB Digibank password has been changed successfully at your request». Ни таблицы, ни сумм, ни номеров счетов, ни имени.
- Фикстура: `app/fixtures/vcb/service/01-password-change.html` — настоящая вёрстка без изменений (личных данных в теле нет).

## Другие служебные письма
По выгрузке Takeout (см. [transfer-receipt.md](transfer-receipt.md)) приходят ещё регистрация Digibank, повторная активация и согласие на обработку данных. Точные темы не записаны — добавлять в список по мере появления образцов, а не наугад.

## Правило
- Сначала письмо разбирается как квитанция. Если разбор удался — это операция, тема не важна.
- Если не удался, а тема из списка служебных — итог `skip`, ярлык `zen/skip`, без алерта в Telegram. Письмо считается обработанным окончательно.
- Иначе — `zen/unparsed`, как раньше.

Порядок «сначала разбор» нужен, чтобы список тем не мог спрятать операцию. Сравнение темы — по подстроке без учёта регистра и диакритики.

Реализация: `app/src/core/banks/vcb/service.ts`, вызов — `processEmail` в `app/src/core/pipeline.ts`.
