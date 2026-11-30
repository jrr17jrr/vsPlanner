import { NotesClient } from "@/components/notes/notes-client";
import { listNotes } from "@/lib/supabase/notes-actions";
import { PageHeader } from "@/components/shared/page-header";
export default async function Page() {
 try { return <NotesClient initialNotes={await listNotes()} />; }
 catch { return <div className="space-y-4"><PageHeader title="Anotações" /><p role="alert" className="text-sm text-muted-foreground">Não foi possível carregar as anotações. Tente atualizar a página.</p></div>; }
}
