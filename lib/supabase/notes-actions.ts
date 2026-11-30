"use server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Note } from "@/lib/notes";
async function context() {
 const client = await createSupabaseServerClient();
 const { data: { user }, error } = await client.auth.getUser();
 if (error || !user) throw new Error("Faça login novamente.");
 return { db: client as unknown as SupabaseClient, uid: user.id };
}
const fields = "id,title,content,pinned,created_at,updated_at";
export async function listNotes(): Promise<Note[]> {
 const {db,uid} = await context();
 const {data,error} = await db.from("personal_notes").select(fields).eq("user_id",uid).order("pinned",{ascending:false}).order("updated_at",{ascending:false});
 if(error) throw new Error("Não foi possível carregar as anotações.");
 return data as Note[];
}
export async function createNote(): Promise<Note> {
 const {db,uid} = await context();
 const {data,error} = await db.from("personal_notes").insert({user_id:uid}).select(fields).single();
 if(error) throw new Error("Não foi possível criar a anotação.");
 return data as Note;
}
export async function saveNote(id:string, patch:Pick<Note,"title"|"content"|"pinned">): Promise<Note> {
 const {db,uid} = await context();
 if(typeof patch.title !== "string" || patch.title.length > 200 || typeof patch.content !== "string" || patch.content.length > 50000 || typeof patch.pinned !== "boolean") throw new Error("Anotação inválida.");
 const {data,error} = await db.from("personal_notes").update({title:patch.title,content:patch.content,pinned:patch.pinned}).eq("id",id).eq("user_id",uid).select(fields).single();
 if(error) throw new Error("Não foi possível salvar a anotação.");
 return data as Note;
}
export async function deleteNote(id:string): Promise<void> {
 const {db,uid} = await context();
 const {error} = await db.from("personal_notes").delete().eq("id",id).eq("user_id",uid).select("id").single();
 if(error) throw new Error("Não foi possível excluir a anotação.");
}
