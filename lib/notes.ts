export type Note = { id: string; title: string; content: string; pinned: boolean; created_at: string; updated_at: string };
const normalize = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export function filterNotes(notes: Note[], query: string) {
 const q = normalize(query.trim());
 return notes.filter(n => normalize(n.title + " " + n.content).includes(q)).sort((a,b) => Number(b.pinned)-Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
}
