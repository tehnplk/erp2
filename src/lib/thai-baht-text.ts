const DIGIT_TEXT = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const POSITION_TEXT = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

// A trailing 1 reads เอ็ด whenever anything precedes it, including the millions part (1,000,001).
const readInteger = (num: number, hasHigherPart = false): string => {
  if (num >= 1_000_000) {
    return `${readInteger(Math.floor(num / 1_000_000))}ล้าน${readInteger(num % 1_000_000, true)}`;
  }

  const digits = String(num).split('').map(Number);
  return digits
    .map((digit, index) => {
      const position = digits.length - index - 1;
      if (digit === 0) return '';
      if (position === 1) {
        return digit === 1 ? 'สิบ' : digit === 2 ? 'ยี่สิบ' : `${DIGIT_TEXT[digit]}สิบ`;
      }
      if (position === 0 && digit === 1 && (digits.length > 1 || hasHigherPart)) return 'เอ็ด';
      return `${DIGIT_TEXT[digit]}${POSITION_TEXT[position]}`;
    })
    .join('');
};

export const thaiBahtText = (value?: number | string | null) => {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount)) {
    return '';
  }

  const satangTotal = Math.round(Math.abs(amount) * 100);
  const baht = Math.floor(satangTotal / 100);
  const satang = satangTotal % 100;
  const bahtText = baht === 0 ? 'ศูนย์บาท' : `${readInteger(baht)}บาท`;
  return satang === 0 ? `${bahtText}ถ้วน` : `${bahtText}${readInteger(satang)}สตางค์`;
};
