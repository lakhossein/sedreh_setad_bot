// Single source for Persian-digit rendering across ui/app/domain/ops.
export const fa=value=>String(value).replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d]);
