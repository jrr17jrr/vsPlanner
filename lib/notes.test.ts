import { describe,it,expect } from "vitest";
import { filterNotes,type Note } from "./notes";
const base:Note={id:"a",title:"Reunião",content:"Cliente",pinned:false,created_at:"2026-11-01",updated_at:"2026-11-01"};
describe("anotações",()=>{
 it("pesquisa título e conteúdo sem acentos ou caixa",()=>{expect(filterNotes([base],"REUNIAO")).toEqual([base]);expect(filterNotes([base],"cliente")).toEqual([base]);expect(filterNotes([base],"xyz")).toEqual([])});
 it("fixadas primeiro e depois mais recentes sem alterar a lista",()=>{const b={...base,id:"b",pinned:true};const c={...base,id:"c",updated_at:"2026-11-02"};const rows=[base,c,b];expect(filterNotes(rows,"").map(n=>n.id)).toEqual(["b","c","a"]);expect(rows[0]).toBe(base)});
});
