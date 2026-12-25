import * as fs from 'node:fs';
import * as path from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
    entry     : [ 'src/timer.ts' ],
    format    : [ 'cjs', 'esm' ],
    dts       : true,
    sourcemap : false,
    minify    : false,
    clean     : true,
    shims     : true,
    splitting : false,
    onSuccess : async () =>
    {
        const patch = '\nif (typeof module !== "undefined" && module.exports && typeof module.exports.default === "function") { const def = module.exports.default; Object.assign(def, module.exports); Object.defineProperty(def, "__esModule", { value: true }); module.exports = def; }\n';
        const cjsFile = path.resolve( 'dist/timer.cjs' );

        if( fs.existsSync( cjsFile ))
        {
            const content = fs.readFileSync( cjsFile, 'utf8' );

            if( !content.includes( 'Object.assign(def, module.exports)' ))
            {
                fs.writeFileSync( cjsFile, content + patch, 'utf8' );
            }
        }
    }
});
