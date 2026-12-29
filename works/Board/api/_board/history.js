// 全履歴を1つのテキストにまとめる。entries は新しい順で渡ってくる
const when = (at, options) => new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", ...options });
const full = (at) => when(at, { year: "numeric", month: "long", day: "numeric" });
const indent = (text, space) => text.split("\n").join("\n" + space);

function day(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("ja-JP", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric", weekday: "short" });
}

function letter(entry, partner) {
  const lines = [`[${when(entry.at)}] ${entry.name}`];
  // 読んでいない手紙の中身は出さない。ここで読めると、相手に開封が伝わらないため
  if (!entry.mine && !entry.openedAt) return [...lines, "(未開封)"].join("\n");
  if (entry.text) lines.push(entry.text);
  if (entry.photos.length) lines.push(`添付: 写真${entry.photos.length}枚`);
  for (const file of entry.files) lines.push(`添付: ${file.name}`);
  const reader = entry.mine ? `${partner}さん` : "自分";
  lines.push(entry.openedAt ? `開封: ${full(entry.openedAt)} (${reader})` : `開封: ${reader}はまだ開封していません`);
  if (entry.comments.length) {
    lines.push("コメント:");
    for (const c of entry.comments) lines.push(`  ・${c.name} (${full(c.at)})`, `    ${indent(c.text, "    ")}`);
  }
  return lines.join("\n");
}

export function historyText(entries, { partner, at }) {
  const parts = [`オンライン糸電話 全履歴\n書き出した日時: ${full(at)}\n手紙: ${entries.length}通`];
  let last = "";
  for (const entry of [...entries].reverse()) {
    if (entry.date !== last) parts.push(`==============================\n${day(entry.date)}\n==============================`);
    last = entry.date;
    parts.push(letter(entry, partner));
  }
  return parts.join("\n\n") + "\n";
}
