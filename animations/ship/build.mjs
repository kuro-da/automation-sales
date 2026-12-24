import {build} from "esbuild";
import {readFileSync} from "node:fs";
import {resolve,dirname} from "node:path";
// Keep the standalone preview usable via file:// without a server or CDN.
await build({
 entryPoints:["animations/ship/deck.ts"],bundle:true,minify:true,outfile:"public/login/voyage/deck.js",
 banner:{js:"/*! Three.js - MIT license, see THREE-LICENSE.txt */"},
 plugins:[{name:"local-deck",setup(b){
   b.onResolve({filter:/.*/},({path,importer})=>{
     const file=path==="three"?"node_modules/three/build/three.module.js":
       path.startsWith("three/")?"node_modules/"+path:
       resolve(importer?dirname(importer):process.cwd(),path);
     return {path:resolve(file.match(/\.[jt]s$/)?file:file+".ts"),namespace:"deck"};
   });
   b.onLoad({filter:/.*/,namespace:"deck"},({path})=>({contents:readFileSync(path,"utf8"),loader:path.endsWith(".ts")?"ts":"js"}));
 }}]
});
