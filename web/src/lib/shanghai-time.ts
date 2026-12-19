const shanghaiDateTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Formats an ISO timestamp in Asia/Shanghai (UTC+8) as `YYYY-MM-DD HH:mm` or `YYYY-MM-DD HH:mm UTC+8`. */
export function formatShanghaiDateTime(
  value: string,
  options: { readonly withOffsetLabel?: boolean } = {},
): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  let year = '';
  let month = '';
  let day = '';
  let hour = '';
  let minute = '';
  for (const part of shanghaiDateTimeFormatter.formatToParts(new Date(parsed))) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = part.value;
    else if (part.type === 'minute') minute = part.value;
  }
  if (hour === '24') hour = '00';
  const formatted = `${year}-${month}-${day} ${hour}:${minute}`;
  return options.withOffsetLabel === false ? formatted : `${formatted} UTC+8`;
}
