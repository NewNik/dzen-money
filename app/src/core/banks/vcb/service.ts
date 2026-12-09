// Служебные письма VCB без операции (смена пароля и т. п.). Описание — kb/vcb-emails/service.md.
import { foldText } from '../../zen/rules';

/**
 * Темы служебных писем: подстрока темы после `foldText` (без регистра и диакритик).
 * Только подтверждённые образцом — догадок не добавлять.
 */
const SERVICE_SUBJECTS: { match: string; what: string }[] = [
  // `Đổi mật khẩu VCB Digibank/VCB Digibank password change`, образец 27.11.2026
  { match: 'doi mat khau vcb digibank', what: 'смена пароля Digibank' },
  { match: 'vcb digibank password change', what: 'смена пароля Digibank' },
];

/** Что это за служебное письмо, или `null`, если тема не из списка. */
export function vcbServiceKind(subject: string): string | null {
  const s = foldText(subject);
  return SERVICE_SUBJECTS.find((x) => s.includes(x.match))?.what ?? null;
}
