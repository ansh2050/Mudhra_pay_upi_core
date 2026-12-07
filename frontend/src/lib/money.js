/**
 * Strict integer-paise money utilities (no floating-point arithmetic drift).
 */

export function parseRupeesToPaise(input) {
  if (input === null || input === undefined) {
    throw new Error('Amount is required.');
  }
  const cleaned = String(input).trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error('Enter a valid amount in ₹ (up to 2 decimal places).');
  }
  const [wholePart, fracPart = ''] = cleaned.split('.');
  const rupees = BigInt(wholePart);
  const paiseFraction = BigInt(fracPart.padEnd(2, '0'));
  const totalPaise = rupees * 100n + paiseFraction;
  if (totalPaise <= 0n) {
    throw new Error('Amount must be greater than ₹0.00.');
  }
  return totalPaise;
}

export function formatPaiseToINR(paiseInput, { showSymbol = true } = {}) {
  if (paiseInput === null || paiseInput === undefined || paiseInput === '') {
    return showSymbol ? '₹0.00' : '0.00';
  }
  const raw = typeof paiseInput === 'bigint' ? paiseInput : BigInt(String(paiseInput));
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const rupees = abs / 100n;
  const paise = abs % 100n;

  const formattedRupees = formatIndianInteger(rupees.toString());
  const formattedPaise = paise.toString().padStart(2, '0');
  const sign = negative ? '-' : '';
  const symbol = showSymbol ? '₹' : '';
  return `${sign}${symbol}${formattedRupees}.${formattedPaise}`;
}

export function formatSignedPaiseToINR(paiseInput, direction) {
  const formatted = formatPaiseToINR(paiseInput);
  if (direction === 'CREDIT') return `+${formatted}`;
  if (direction === 'DEBIT') return `-${formatted}`;
  return formatted;
}

function formatIndianInteger(digits) {
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${groupedRest},${lastThree}`;
}

export function shortUuid(id) {
  if (!id || typeof id !== 'string') return '—';
  if (id.length <= 14) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

export function formatTimestamp(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
