import { it, expect } from "vitest";
import {mkdtempSync, writeFileSync, mkdirSync, rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {selectVaultNoteSnapshots,versionOf} from "./vault";

it("permits short marked body, suppresses formatting/rename duplicates, and offers new versions separately",()=>{
  const vaultRoot=mkdtempSync(join(tmpdir(),"radio-version-"));
  try{
    mkdirSync(join(vaultRoot,"N"));
    const put=(file:string,body:string)=>writeFileSync(join(vaultRoot,"N",file),body);
    const args={vaultRoot,folders:["N"],limit:10};
    put("a.md","#radio\n感悟");
    put("empty.md","#radio");
    put("b.md","太短");
    expect(selectVaultNoteSnapshots(args).map(n=>n.filename)).toEqual(["N/a.md"]);
    const history=[{filename:"N/a.md",digest:versionOf("#radio\n感悟")}];
    put("renamed.md","---\ntags: [radio]\n---\n**感悟**");
    put("a.md","#radio\n更新的感悟");
    expect(selectVaultNoteSnapshots({...args,history})).toHaveLength(0);
    expect(selectVaultNoteSnapshots({...args,history,versions:"changed"}).map(n=>n.filename)).toEqual(["N/a.md"]);
  }finally{rmSync(vaultRoot,{recursive:true,force:true});}
});
