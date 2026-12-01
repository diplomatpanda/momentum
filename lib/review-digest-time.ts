export function dueKeyForLocalTime(time: string, now: number) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !now) return null;
  const date = new Date(now);
  const scheduled = new Date(date);
  const [hours, minutes] = time.split(":").map(Number);
  scheduled.setHours(hours, minutes, 0, 0);
  if (date < scheduled) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T${time}`;
}
