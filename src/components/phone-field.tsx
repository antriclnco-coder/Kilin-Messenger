"use client";

import { ChevronDownIcon } from "@/components/icons";
import {
  composePhone,
  countryById,
  countryOfPhone,
  formatLocal,
  PHONE_COUNTRIES,
  type PhoneCountry,
} from "@/lib/phone";

/*
  Номер телефона: страна (флаг и код) и цифры после кода.
  Страна — обычный <select>: на телефоне открывается системное колесо,
  с клавиатуры выбирается стрелками.
*/

export type PhoneValue = { country: PhoneCountry; local: string };

export function phoneValueFrom(phone: string | null | undefined): PhoneValue {
  const country = (phone && countryOfPhone(phone)) || PHONE_COUNTRIES[0];
  const local = phone ? phone.replace(/\D/g, "").slice(country.code.length) : "";
  return { country, local };
}

// Номер для сервера: null — поле пустое, undefined — введён не до конца.
export function phoneFromValue(value: PhoneValue): string | null | undefined {
  if (!value.local.replace(/\D/g, "")) return null;
  return composePhone(value.country, value.local) ?? undefined;
}

type Props = {
  id?: string;
  value: PhoneValue;
  onChange: (value: PhoneValue) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
};

export function PhoneField({ id, value, onChange, disabled, invalid, describedBy }: Props) {
  const { country } = value;

  return (
    <div className="flex gap-2">
      <label className="relative shrink-0">
        <span className="sr-only">Страна</span>
        <select
          value={country.id}
          disabled={disabled}
          onChange={(e) => {
            const next = countryById(e.target.value) ?? PHONE_COUNTRIES[0];
            onChange({ country: next, local: value.local.slice(0, next.digits) });
          }}
          className="field appearance-none tabular-nums"
          style={{ width: "7.25rem", paddingRight: "2rem" }}
        >
          {PHONE_COUNTRIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.flag} +{c.code}
            </option>
          ))}
        </select>
        <ChevronDownIcon
          size={16}
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"
        />
      </label>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        value={formatLocal(country, value.local)}
        onChange={(e) => {
          let digits = e.target.value.replace(/\D/g, "");
          // Вставили номер целиком, с кодом страны или через восьмёрку.
          if (digits.length > country.digits) {
            if (digits.startsWith(country.code)) digits = digits.slice(country.code.length);
            else if (country.id === "ru" && digits.startsWith("8")) digits = digits.slice(1);
          }
          onChange({ country, local: digits.slice(0, country.digits) });
        }}
        disabled={disabled}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-label={`Номер телефона, ${country.name}`}
        placeholder={country.example}
        className="field min-w-0 flex-1 tabular-nums"
      />
    </div>
  );
}
