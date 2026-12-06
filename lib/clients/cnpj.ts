/** Valida CNPJ (14 dígitos + dígitos verificadores). Guarda-se só dígitos. */
export function normalizeCnpj(input: string): string { return input.replace(/\D/g, ""); }

export function isValidCnpj(input: string): boolean {
  const c = normalizeCnpj(input);
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
  const dv = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = w.reduce((s, x, i) => s + x * Number(c[i]), 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(12) === Number(c[12]) && dv(13) === Number(c[13]);
}

/** Valida CPF (11 dígitos + dígitos verificadores). */
export function isValidCpf(input: string): boolean {
  const c = normalizeCnpj(input);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (len: number) => {
    const sum = Array.from({ length: len }, (_, i) => Number(c[i]) * (len + 1 - i)).reduce((a, b) => a + b, 0);
    const r = (sum * 10) % 11;
    return r >= 10 ? 0 : r;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

/** Clientes podem ser empresa (CNPJ) ou pessoa física (CPF). */
export const isValidDocument = (input: string): boolean => isValidCnpj(input) || isValidCpf(input);
