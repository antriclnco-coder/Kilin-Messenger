/*
  Имя, фамилия и номер телефона — общие правила для клиента и сервера.

  Номер храним в формате E.164 без пробелов: «+79161234567». Страны —
  пока три, у каждой свой код и длина номера после кода.
*/

export type PhoneCountry = {
  id: "ru" | "ua" | "by";
  name: string;
  flag: string;
  code: string; // код страны без «+»
  digits: number; // сколько цифр после кода
  example: string; // как выглядит номер после кода
};

export const PHONE_COUNTRIES: PhoneCountry[] = [
  { id: "ru", name: "Россия", flag: "🇷🇺", code: "7", digits: 10, example: "912 345-67-89" },
  { id: "ua", name: "Украина", flag: "🇺🇦", code: "380", digits: 9, example: "50 123 45 67" },
  { id: "by", name: "Беларусь", flag: "🇧🇾", code: "375", digits: 9, example: "29 123-45-67" },
];

export const MAX_NAME_LENGTH = 40;

// Лишние пробелы внутри и по краям имени убираем, длину ограничиваем.
export function cleanName(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function fullName(firstName: string | null | undefined, lastName: string | null | undefined): string {
  return [firstName, lastName].map((part) => (part ?? "").trim()).filter(Boolean).join(" ");
}

export function countryById(id: string): PhoneCountry | undefined {
  return PHONE_COUNTRIES.find((c) => c.id === id);
}

// Страна по полному номеру: самый длинный подходящий код.
export function countryOfPhone(phone: string): PhoneCountry | undefined {
  const digits = phone.replace(/\D/g, "");
  return [...PHONE_COUNTRIES]
    .sort((a, b) => b.code.length - a.code.length)
    .find((c) => digits.startsWith(c.code) && digits.length === c.code.length + c.digits);
}

// Номер из формы (страна + цифры после кода) → E.164 или null, если не подходит.
export function composePhone(country: PhoneCountry, local: string): string | null {
  let digits = local.replace(/\D/g, "");
  // Российский номер часто вводят с восьмёркой: 8 912 … — это тот же +7 912 …
  if (country.id === "ru" && digits.length === 11 && digits.startsWith("8")) digits = digits.slice(1);
  if (digits.length === country.code.length + country.digits && digits.startsWith(country.code)) {
    digits = digits.slice(country.code.length);
  }
  if (digits.length !== country.digits) return null;
  return `+${country.code}${digits}`;
}

// Произвольная запись номера (из поиска, из запроса API) → E.164 или null.
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (!digits) return null;
  const country = countryOfPhone(digits);
  if (country) return `+${digits}`;
  // Российский номер через восьмёрку.
  if (digits.length === 11 && digits.startsWith("8")) return `+7${digits.slice(1)}`;
  return null;
}

// Цифры после кода, как их удобно читать: 912 345-67-89.
export function formatLocal(country: PhoneCountry, local: string): string {
  const d = local.replace(/\D/g, "").slice(0, country.digits);
  const groups = country.id === "ru" ? [3, 3, 2, 2] : [2, 3, 2, 2];
  const parts: string[] = [];
  let at = 0;
  for (const size of groups) {
    if (at >= d.length) break;
    parts.push(d.slice(at, at + size));
    at += size;
  }
  if (country.id === "ua") return parts.join(" ");
  // RU и BY: первая группа отдельно, остальные через дефис.
  return parts.length <= 1 ? parts.join("") : `${parts[0]} ${parts.slice(1).join("-")}`;
}

// Полный номер для показа: +7 912 345-67-89.
export function formatPhone(phone: string): string {
  const country = countryOfPhone(phone);
  if (!country) return phone;
  const local = phone.replace(/\D/g, "").slice(country.code.length);
  return `+${country.code} ${formatLocal(country, local)}`;
}
