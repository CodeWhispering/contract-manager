/**
 * Origem: cpf-validator (#5 do portfólio), sem alterações no algoritmo.
 * Validação, formatação e geração de CPF.
 *
 * Os dois dígitos verificadores (DV) são calculados por módulo 11:
 *   DV1: os 9 primeiros dígitos × pesos 10…2
 *   DV2: os 9 primeiros dígitos + DV1 × pesos 11…2
 *   Para cada um: resto = soma % 11; DV = resto < 2 ? 0 : 11 − resto
 */

/** Região fiscal indicada pelo 9º dígito (Receita Federal). */
export const FISCAL_REGIONS = {
  0: ['RS'],
  1: ['DF', 'GO', 'MS', 'MT', 'TO'],
  2: ['AC', 'AM', 'AP', 'PA', 'RO', 'RR'],
  3: ['CE', 'MA', 'PI'],
  4: ['AL', 'PB', 'PE', 'RN'],
  5: ['BA', 'SE'],
  6: ['MG'],
  7: ['ES', 'RJ'],
  8: ['SP'],
  9: ['PR', 'SC'],
};

export const REASONS = {
  empty: 'Informe um CPF',
  chars: 'Contém caracteres que não são números, ponto, hífen ou espaço',
  length: 'Um CPF tem 11 dígitos',
  repeated: 'Sequências de dígitos iguais não são CPFs válidos',
  checkDigit: 'Dígitos verificadores não conferem',
};

/** Mantém apenas os dígitos. */
export function onlyDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/** Formata 11 dígitos como 000.000.000-00. */
export function format(digits) {
  const clean = onlyDigits(digits);
  if (clean.length !== 11) throw new RangeError('O CPF deve ter 11 dígitos para ser formatado');
  return clean.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
}

/** Máscara progressiva para o campo de digitação ("5299" → "529.9"). */
export function mask(value) {
  const digits = onlyDigits(value).slice(0, 11);
  const parts = [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6, 9)].filter(Boolean);
  const body = parts.join('.');
  const check = digits.slice(9, 11);
  return check ? `${body}-${check}` : body;
}

/**
 * Calcula um dígito verificador e devolve os passos (para exibição didática).
 * @param {string} digits base de 9 (DV1) ou 10 (DV2) dígitos
 */
export function checkDigit(digits) {
  if (!/^\d{9,10}$/.test(digits)) throw new RangeError('Base deve ter 9 ou 10 dígitos');
  const firstWeight = digits.length + 1;
  const terms = [...digits].map((char, index) => {
    const digit = Number(char);
    const weight = firstWeight - index;
    return { digit, weight, product: digit * weight };
  });
  const sum = terms.reduce((total, term) => total + term.product, 0);
  const remainder = sum % 11;
  const result = remainder < 2 ? 0 : 11 - remainder;
  return { terms, sum, remainder, result };
}

export function computeCheckDigits(base9) {
  const first = checkDigit(base9);
  const second = checkDigit(base9 + first.result);
  return { first, second, digits: `${first.result}${second.result}` };
}

export function regionOf(digits) {
  return FISCAL_REGIONS[Number(digits[8])];
}

/**
 * Valida um CPF digitado.
 * @returns {{ valid: boolean, reason: string|null, digits: string, formatted: string|null,
 *             region: string[]|null, calculation: object|null, expected: string|null }}
 */
export function validate(input) {
  const raw = String(input ?? '').trim();
  const digits = onlyDigits(raw);
  const base = { valid: false, digits, formatted: null, region: null, calculation: null, expected: null };

  if (raw === '') return { ...base, reason: REASONS.empty };
  if (!/^[\d.\-\s]+$/.test(raw)) return { ...base, reason: REASONS.chars };
  if (digits.length !== 11) {
    return { ...base, reason: `${REASONS.length} (encontrados ${digits.length})` };
  }

  const formatted = format(digits);
  const calculation = computeCheckDigits(digits.slice(0, 9));
  const withFormat = { ...base, formatted, calculation, expected: calculation.digits, region: regionOf(digits) };

  if (/^(\d)\1{10}$/.test(digits)) return { ...withFormat, reason: REASONS.repeated };
  if (digits.slice(9) !== calculation.digits) {
    return {
      ...withFormat,
      reason: `${REASONS.checkDigit}: esperado ${calculation.digits}, informado ${digits.slice(9)}`,
    };
  }
  return { ...withFormat, valid: true, reason: null };
}

export function isValid(input) {
  return validate(input).valid;
}

function cryptoInt(max) {
  const [value] = globalThis.crypto.getRandomValues(new Uint32Array(1));
  return value % max; // max ≤ 10: viés desprezível (< 3·10⁻⁹) para dados de teste
}

/**
 * Gera um CPF válido para testes de software.
 * @param {{ regionDigit?: number, formatted?: boolean, randomInt?: (max: number) => number }} options
 */
export function generate({ regionDigit, formatted = true, randomInt = cryptoInt } = {}) {
  if (regionDigit !== undefined && !(Number.isInteger(regionDigit) && regionDigit >= 0 && regionDigit <= 9)) {
    throw new RangeError('A região deve ser um dígito de 0 a 9');
  }

  let base;
  do {
    const first8 = Array.from({ length: 8 }, () => randomInt(10)).join('');
    base = first8 + (regionDigit ?? randomInt(10));
  } while (/^(\d)\1{8}$/.test(base)); // evita bases como 111111111

  const digits = base + computeCheckDigits(base).digits;
  return formatted ? format(digits) : digits;
}
