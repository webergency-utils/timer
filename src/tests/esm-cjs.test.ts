import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const currentDir = path.dirname( fileURLToPath( import.meta.url ));
const distEsmPath = path.resolve( currentDir, '../../dist/timer.js' );
const distCjsPath = path.resolve( currentDir, '../../dist/timer.cjs' );
const requireCjs = createRequire( import.meta.url );

describe( 'Built ESM & CJS Dual Package Exports', () =>
{
    it( 'imports dist/timer.js cleanly in Node.js ESM and executes Timer', async () =>
    {
        // Arrange
        const esmUrl = pathToFileURL( distEsmPath ).href;

        // Act
        const mod = await import( esmUrl );
        const timerDefault = new mod.default( 'esm-default' );
        const timerNamed = new mod.Timer( 'esm-named' );
        let fired = false;

        timerDefault.set( 't1', 1000, () => { fired = true });
        timerNamed.set( 't2', '0 12 * * *', () => {}, { timezone : 'UTC' });

        // Assert
        expect( mod.Timer ).toBe( mod.default );
        expect( mod.getNextCronDate ).toBeUndefined();
        expect( timerDefault.size ).toBe( 1 );
        expect( timerNamed.size ).toBe( 1 );
        expect( fired ).toBe( false );

        timerDefault.destroy();
        timerNamed.destroy();
    });

    it( 'requires dist/timer.cjs cleanly in Node.js CJS via direct, .default, and named exports', () =>
    {
        // Arrange & Act
        const DirectTimer = requireCjs( distCjsPath );
        const tDirect = new DirectTimer( 'cjs-direct' );
        const tDefault = new DirectTimer.default( 'cjs-default' );
        const tNamed = new DirectTimer.Timer( 'cjs-named' );

        tDirect.set( 't1', 1000, () => {});
        tDefault.set( 't2', 1000, () => {});
        tNamed.set( 't3', '0 12 * * *', () => {}, { timezone : 'UTC' });

        // Assert
        expect( typeof DirectTimer ).toBe( 'function' );
        expect( DirectTimer.default ).toBe( DirectTimer );
        expect( DirectTimer.Timer ).toBe( DirectTimer );
        expect( DirectTimer.getNextCronDate ).toBeUndefined();
        expect( tDirect.size ).toBe( 1 );
        expect( tDefault.size ).toBe( 1 );
        expect( tNamed.size ).toBe( 1 );

        tDirect.destroy();
        tDefault.destroy();
        tNamed.destroy();
    });
});
