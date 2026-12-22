import module from "node:module";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const TS_EXTENSIONS=[".ts",".tsx",".mts",".cts"];

export function registerTsRuntime(){
  module.registerHooks({
    resolve(specifier,context,nextResolve){
      try{
        return nextResolve(specifier,context);
      }catch(error){
        if(!specifier.startsWith("./")&&!specifier.startsWith("../"))throw error;
        let parent;
        try{parent=fileURLToPath(context.parentURL);}catch{throw error;}
        const base=path.resolve(path.dirname(parent),specifier);
        const tsBase=base.replace(/\.(?:js|mjs|cjs)$/,"");
        const candidates=[
          ...TS_EXTENSIONS.map(ext=>tsBase+ext),
          ...TS_EXTENSIONS.map(ext=>path.join(tsBase,"index"+ext)),
        ];
        for(const candidate of candidates){
          try{
            if(fs.statSync(candidate).isFile())return{url:pathToFileURL(candidate).href,shortCircuit:true};
          }catch{}
        }
        throw error;
      }
    },
  });
}
