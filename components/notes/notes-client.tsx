"use client";
import { useState, useRef, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/shared/page-header";
import { filterNotes, type Note } from "@/lib/notes";
import { createNote, saveNote, deleteNote } from "@/lib/supabase/notes-actions";
import { toast } from "sonner";
const date = (s:string) => new Date(s).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"});
function Editor({note,onSaved,onDeleted}:{note:Note;onSaved:(n:Note)=>void;onDeleted:(id:string)=>void}) {
 const [draft,setDraft]=useState(note);
 const latest=useRef(note);
 const saved=useRef(note);
 const queue=useRef<Promise<boolean>>(Promise.resolve(true));
 const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const [status,setStatus]=useState("Salvo");
 const [deleting,setDeleting]=useState(false);
 const dirty=()=>latest.current.title!==saved.current.title || latest.current.content!==saved.current.content || latest.current.pinned!==saved.current.pinned;
 function flush(){
  if(timer.current) clearTimeout(timer.current);
  timer.current=null;
  queue.current=queue.current.then(async()=>{
   if(!dirty())return true;
   const snapshot=latest.current;
   try{
    const result=await saveNote(snapshot.id,snapshot);
    saved.current=result;
    onSaved(result);
    setDraft(d=>({...d,updated_at:result.updated_at}));
    setStatus(dirty()?"Alterações pendentes":"Salvo");
    return true;
   }catch{setStatus("Erro ao salvar — tente novamente");return false;}
  });
  return queue.current;
 }
 function change(patch:Partial<Note>){
  latest.current={...latest.current,...patch};
  setDraft(latest.current);
  setStatus("Salvando…");
  if(timer.current)clearTimeout(timer.current);
  timer.current=setTimeout(()=>{void flush()},500);
 }
 useEffect(()=>{
  function warn(e:BeforeUnloadEvent){if(latest.current.title!==saved.current.title||latest.current.content!==saved.current.content||latest.current.pinned!==saved.current.pinned){e.preventDefault();e.returnValue="";}}
  window.addEventListener("beforeunload",warn);
  return ()=>window.removeEventListener("beforeunload",warn);
 },[]);
 async function remove(){
  if(!window.confirm("Excluir esta anotação?"))return;
  setDeleting(true);
  if(timer.current)clearTimeout(timer.current);
  await queue.current;
  try{await deleteNote(note.id);onDeleted(note.id);}
  catch{toast.error("Não foi possível excluir.");setDeleting(false);void flush();}
 }
 return <article className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <span aria-live="polite" className="text-xs text-muted-foreground">{status}</span>
   <div className="flex flex-wrap gap-2">
    <Button variant="outline" size="sm" disabled={deleting} aria-pressed={draft.pinned} onClick={()=>change({pinned:!draft.pinned})}>{draft.pinned?"Desafixar":"Fixar"}</Button>
    <Button variant="outline" size="sm" disabled={deleting} onClick={()=>void remove()}>Excluir</Button>
   </div>
  </div>
  <Input aria-label="Título" placeholder="Título" maxLength={200} value={draft.title} disabled={deleting} onChange={e=>change({title:e.target.value})} onBlur={()=>void flush()} />
  <Textarea aria-label="Conteúdo" placeholder="Escreva sua anotação…" maxLength={50000} className="min-h-40 resize-y" value={draft.content} disabled={deleting} onChange={e=>change({content:e.target.value})} onBlur={()=>void flush()} />
  {status.startsWith("Erro")&&<Button variant="outline" size="sm" onClick={()=>void flush()}>Tentar salvar novamente</Button>}
  <div className="space-y-1 text-xs text-muted-foreground"><p>Criada: {date(draft.created_at)}</p><p>Atualizada: {date(draft.updated_at)}</p></div>
 </article>;
}
export function NotesClient({initialNotes}:{initialNotes:Note[]}){
 const [notes,setNotes]=useState(initialNotes);
 const [query,setQuery]=useState("");
 const [creating,setCreating]=useState(false);
 const visible=new Set(filterNotes(notes,query).map(n=>n.id));
 async function add(){
  setCreating(true);
  try{const n=await createNote();setQuery("");setNotes(old=>[n,...old]);}
  catch{toast.error("Não foi possível criar a anotação.");}
  finally{setCreating(false);}
 }
 return <div className="space-y-4">
  <PageHeader title="Anotações" description="Organize suas ideias e lembretes pessoais." actions={<Button disabled={creating} onClick={()=>void add()}>Nova anotação</Button>} />
  <Input type="search" aria-label="Pesquisar anotações" placeholder="Pesquisar por título ou conteúdo…" value={query} onChange={e=>setQuery(e.target.value)} />
  {!visible.size&&<p className="text-sm text-muted-foreground">{notes.length?"Nenhuma anotação encontrada.":"Nenhuma anotação criada."}</p>}
  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{filterNotes(notes,"").map(n=><div key={n.id} className={visible.has(n.id)?"min-w-0":"hidden"}><Editor note={n} onSaved={updated=>setNotes(old=>old.map(x=>x.id===updated.id?updated:x))} onDeleted={id=>setNotes(old=>old.filter(x=>x.id!==id))} /></div>)}</div>
 </div>;
}
