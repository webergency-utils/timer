import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import Timer from '../timer';
import { getNextCronDate } from '../cron';

let shouldMockRescheduleError = false;

vi.mock( '../cron', async ( importOriginal ) => 
{
    const actual = await importOriginal<typeof import( '../cron' )>();

    return {
        ...actual,
        getNextCronDate : ( cron: string, fromDate?: Date, timeZone?: string ) => 
        {
            if( cron === 'trigger-reschedule-error' ) 
            {
                if( shouldMockRescheduleError ) 
                {
                    throw new Error( 'No matching execution date found within 5 years.' );
                }

                return new Date( Date.now() + 1000 );
            }

            return actual.getNextCronDate( cron, fromDate, timeZone );
        }
    };
});

describe( 'Timer tests', () =>
{
    beforeEach(() =>
    {
        vi.useFakeTimers();
    });

    afterEach(() =>
    {
        Timer.resume();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    test( 'should generate unique IDs', () =>
    {
        const id1 = Timer.id( 'pref_' );
        const id2 = Timer.id( 'pref_' );

        expect( id1 ).not.toBe( id2 );
        expect( id1.startsWith( 'pref_' )).toBe( true );

        const timer = new Timer();
        const id3 = timer.id( 'inst_' );

        expect( id3.startsWith( 'inst_' )).toBe( true );
    });

    test( 'should allow creating multiple timers with the same name', () =>
    {
        const name = 'shared-name';
        const t1 = new Timer( name );
        const t2 = new Timer( name );

        expect( t1 ).toBeInstanceOf( Timer );
        expect( t2 ).toBeInstanceOf( Timer );
        expect( t1 ).not.toBe( t2 );

        t1.destroy();
        t2.destroy();
    });

    test( 'should accept constructor default options and propagate them', () =>
    {
        vi.setSystemTime( new Date( '2026-06-20T12:00:00Z' ));

        const defaultRetry = { attempts : 3, delay : 100, backoff : 'constant' as const };
        const timer = new Timer({ timezone : 'Europe/Prague', retry : defaultRetry });
        const cb = vi.fn();

        // 1. Verify cron timezone uses constructor default
        timer.set( 'tzTask', '0 12 * * *', cb ); // Europe/Prague is UTC+2 in summer, so 12:00 in Prague is 10:00 UTC
        vi.advanceTimersByTime( 22 * 3600 * 1000 ); // Advance to next day 10:00 UTC
        expect( cb ).toHaveBeenCalledTimes( 1 );

        timer.destroy();
    });

    test( 'should validate default timezone in constructor and throw if invalid', () =>
    {
        expect(() => new Timer({ timezone : 'Invalid/Zone' })).toThrow( 'Invalid timezone: Invalid/Zone' );
        expect(() => new Timer( 'some-name', { timezone : 'Invalid/Zone' })).toThrow( 'Invalid timezone: Invalid/Zone' );
    });

    test( 'should fire callback when deadline is reached', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 1000, callback );

        expect( callback ).not.toHaveBeenCalled();

        vi.advanceTimersByTime( 999 );

        expect( callback ).not.toHaveBeenCalled();

        vi.advanceTimersByTime( 20 );

        expect( callback ).toHaveBeenCalledTimes( 1 );
    });

    test( 'should pass custom data to the callback', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();
        const testData = { message : 'hello world' };

        timer.set( 'task1', 500, callback, { data : testData });

        vi.advanceTimersByTime( 500 );

        expect( callback ).toHaveBeenCalledWith({ id : 'task1', data : testData, attempt : 0 });
    });

    test( 'should apply offset and expires correctly', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 500, callback, { offset : 100 });

        vi.advanceTimersByTime( 550 );

        expect( callback ).not.toHaveBeenCalled();

        vi.advanceTimersByTime( 60 );

        expect( callback ).toHaveBeenCalledTimes( 1 );
    });

    test( 'should not fire if expires deadline has already passed significantly (expires option)', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();
        const now = Date.now();

        timer.set( 'task1', now + 500, callback, { expires : now + 550 });

        const dateSpy = vi.spyOn( Date, 'now' ).mockReturnValue( now + 700 );

        vi.advanceTimersByTime( 500 );

        expect( callback ).not.toHaveBeenCalled();

        dateSpy.mockRestore();
    });

    test( 'should postpone an existing timer', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 500, callback );

        const postponed = timer.postpone( 'task1', 1000 );

        expect( postponed ).toBe( true );

        vi.advanceTimersByTime( 600 );

        expect( callback ).not.toHaveBeenCalled();

        vi.advanceTimersByTime( 450 );

        expect( callback ).toHaveBeenCalledTimes( 1 );
    });

    test( 'should fail to postpone a non-existent timer', () =>
    {
        const timer = new Timer();
        const postponed = timer.postpone( 'nonexistent', 1000 );

        expect( postponed ).toBe( false );
    });

    test( 'should unset an existing timer', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 500, callback );

        const unsetResult = timer.unset( 'task1' );

        expect( unsetResult ).toBe( true );

        vi.advanceTimersByTime( 600 );

        expect( callback ).not.toHaveBeenCalled();
    });

    test( 'should return false when unsetting non-existent timer', () =>
    {
        const timer = new Timer();

        expect( timer.unset( 'nonexistent' )).toBe( false );
    });

    test( 'should clear all timers', () =>
    {
        const timer = new Timer();
        const cb1 = vi.fn();
        const cb2 = vi.fn();

        timer.set( 't1', 500, cb1 );
        timer.set( 't2', 800, cb2 );

        timer.clear();

        vi.advanceTimersByTime( 1000 );

        expect( cb1 ).not.toHaveBeenCalled();
        expect( cb2 ).not.toHaveBeenCalled();
    });

    test( 'should respect pause and resume', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 500, callback );

        timer.pause();

        vi.advanceTimersByTime( 600 );

        expect( callback ).not.toHaveBeenCalled();

        timer.resume();

        vi.advanceTimersByTime( 50 );

        expect( callback ).toHaveBeenCalledTimes( 1 );
    });

    test( 'should destroy instance safely', () =>
    {
        const timer = new Timer();
        const callback = vi.fn();

        timer.set( 'task1', 500, callback );

        timer.destroy();

        vi.advanceTimersByTime( 1000 );

        expect( callback ).not.toHaveBeenCalled();
    });

    describe( 'Cron parsing and scheduling', () =>
    {
        test( 'should calculate next cron dates correctly', () =>
        {
            const baseDate = new Date( '2026-06-20T12:00:15.000Z' );
            const d1 = getNextCronDate( '* * * * *', baseDate );

            expect( d1.getMinutes()).toBe( 1 );
            expect( d1.getSeconds()).toBe( 0 );

            const d2 = getNextCronDate( '*/5 * * * *', baseDate );

            expect( d2.getMinutes()).toBe( 5 );
            expect( d2.getSeconds()).toBe( 0 );

            const d3 = getNextCronDate( '0 9 * * 1-5', baseDate );

            expect( d3.getDay()).toBe( 1 );
            expect( d3.getHours()).toBe( 9 );
            expect( d3.getMinutes()).toBe( 0 );

            const d4 = getNextCronDate( '0 0 1 1 *', baseDate );

            expect( d4.getMonth()).toBe( 0 );
            expect( d4.getDate()).toBe( 1 );
            expect( d4.getHours()).toBe( 0 );
            expect( d4.getMinutes()).toBe( 0 );

            const d5 = getNextCronDate( '0 0 1 jan *', baseDate );

            expect( d5.getMonth()).toBe( 0 );
            expect( d5.getDate()).toBe( 1 );

            const d6 = getNextCronDate( '0 9 * * mon', baseDate );

            expect( d6.getDay()).toBe( 1 );
            expect( d6.getHours()).toBe( 9 );
        });

        test( 'should schedule a cron timer and fire repeatedly', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T12:00:00.000Z' ));

            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'cronTask', '* * * * *', callback );

            vi.advanceTimersByTime( 60 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 60 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 3 * 60 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 5 );
        });

        test( 'should unset a cron timer and stop execution', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T12:00:00.000Z' ));

            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'cronTask', '* * * * *', callback );

            vi.advanceTimersByTime( 60 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            timer.unset( 'cronTask' );

            vi.advanceTimersByTime( 2 * 60 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
        });

        test( 'should support postponing a cron timer', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T12:00:00.000Z' ));

            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'cronTask', '* * * * *', callback );

            const postponedDate = new Date( '2026-06-20T12:01:30.000Z' );

            timer.postpone( 'cronTask', postponedDate );

            vi.advanceTimersByTime( 65 * 1000 );

            expect( callback ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 30 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 30 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
        });
    });

    describe( 'Interval scheduling', () =>
    {
        test( 'should schedule a recurring interval timer', () =>
        {
            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'intervalTask', 500, callback, { interval : 200 });

            vi.advanceTimersByTime( 499 );

            expect( callback ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 2 ); // fires first time at 500ms

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 200 ); // fires second time at 700ms

            expect( callback ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 200 ); // fires third time at 900ms

            expect( callback ).toHaveBeenCalledTimes( 3 );
        });

        test( 'should throw an error if cron has an interval option', () =>
        {
            const timer = new Timer();
            const callback = vi.fn();

            expect(() => timer.set( 'task', '* * * * *', callback, { interval : 100 }))
                .toThrowError( 'Cron timers cannot have an interval option.' );
        });

        test( 'should unset an interval timer and stop execution', () =>
        {
            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'intervalTask', 500, callback, { interval : 200 });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            timer.unset( 'intervalTask' );

            vi.advanceTimersByTime( 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
        });

        test( 'should support postponing an interval timer', () =>
        {
            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'intervalTask', 500, callback, { interval : 200 });

            timer.postpone( 'intervalTask', 800 );

            vi.advanceTimersByTime( 790 );

            expect( callback ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 15 ); // fires at 800ms

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 200 ); // fires at 1000ms

            expect( callback ).toHaveBeenCalledTimes( 2 );
        });

        test( 'should handle system delay without catch-up cascades', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn();

            // Scheduled at 100, interval 100
            timer.set( 'intervalTask', 100, callback, { interval : 100 });

            // Delay execution tick until 250ms (now = 250)
            vi.setSystemTime( 250 );
            vi.runOnlyPendingTimers();

            expect( callback ).toHaveBeenCalledTimes( 1 );

            // Next execution should align to 300ms (skipping 200ms)
            vi.advanceTimersByTime( 45 ); // clock is 295ms

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 10 ); // clock is 305ms

            expect( callback ).toHaveBeenCalledTimes( 2 );
        });
    });

    describe( 'Async callback execution', () =>
    {
        test( 'should wait for async callback and schedule next tick relative to end time', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            let resolveFunc: () => void = () => {};
            const callback = vi.fn(() =>
            {
                return new Promise<void>(( resolve ) =>
                {
                    resolveFunc = resolve;
                });
            });

            timer.set( 'asyncTask', 500, callback, { interval : 200 });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.setSystemTime( 650 );
            resolveFunc();
            await Promise.resolve();

            vi.advanceTimersByTime( 150 ); // Clock is 800ms

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 60 ); // Clock is 860ms

            expect( callback ).toHaveBeenCalledTimes( 2 );
        });

        test( 'should support canceling an actively running async timer', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            let resolveFunc: () => void = () => {};
            const callback = vi.fn(() =>
            {
                return new Promise<void>(( resolve ) =>
                {
                    resolveFunc = resolve;
                });
            });

            timer.set( 'asyncTask', 500, callback, { interval : 200 });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            timer.unset( 'asyncTask' );

            resolveFunc();
            await Promise.resolve();

            vi.advanceTimersByTime( 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
        });

        test( 'should support postponing an actively running async timer', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            let resolveFunc: () => void = () => {};
            const callback = vi.fn(() =>
            {
                return new Promise<void>(( resolve ) =>
                {
                    resolveFunc = resolve;
                });
            });

            timer.set( 'asyncTask', 500, callback, { interval : 200 });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 50 ); // clock is 550ms
            timer.postpone( 'asyncTask', new Date( 1000 ));

            vi.advanceTimersByTime( 100 ); // clock is 650ms
            resolveFunc();
            await Promise.resolve();

            vi.advanceTimersByTime( 300 ); // clock is 950ms

            expect( callback ).not.toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 100 ); // clock is 1050ms

            expect( callback ).toHaveBeenCalledTimes( 2 );
        });
    });

    describe( 'Advanced Cron features', () =>
    {
        test( 'should parse abbreviations, wildcards, ranges and steps correctly', () =>
        {
            const next = getNextCronDate( '0 12 * jan-dec/2 mon-fri/2', new Date( '2026-01-01T00:00:00Z' ));

            expect( next ).toBeInstanceOf( Date );
        });

        test( 'should support ? character as wildcard', () =>
        {
            const next1 = getNextCronDate( '0 12 ? * *', new Date( '2026-01-01T00:00:00Z' ));
            const next2 = getNextCronDate( '0 12 * * ?', new Date( '2026-01-01T00:00:00Z' ));

            expect( next1.getHours()).toBe( 12 );
            expect( next2.getHours()).toBe( 12 );
            expect( next1.getDate()).toBe( 1 );
            expect( next2.getDate()).toBe( 1 );
        });

        test( 'should support L qualifier for last day of month', () =>
        {
            const next = getNextCronDate( '0 12 L * *', new Date( '2026-01-01T00:00:00Z' ));

            expect( next.getHours()).toBe( 12 );
            expect( next.getDate()).toBe( 31 );
        });

        test( 'should support LW qualifier for last weekday of month', () =>
        {
            const next = getNextCronDate( '0 12 LW * *', new Date( '2026-02-01T00:00:00Z' ));

            expect( next.getHours()).toBe( 12 );
            expect( next.getDate()).toBe( 27 );
        });

        test( 'should support W qualifier for nearest weekday', () =>
        {
            const next = getNextCronDate( '0 12 15W * *', new Date( '2026-02-01T00:00:00Z' ));

            expect( next.getHours()).toBe( 12 );
            expect( next.getDate()).toBe( 16 );
        });

        test( 'should support # qualifier for nth occurrence of day-of-week in month', () =>
        {
            const next = getNextCronDate( '0 12 * * 5#3', new Date( '2026-02-01T00:00:00Z' ));

            expect( next.getHours()).toBe( 12 );
            expect( next.getDate()).toBe( 20 );
        });

        test( 'should throw syntax error immediately on malformed expression during set', () =>
        {
            const timer = new Timer();
            const callback = vi.fn();

            expect(() => timer.set( 'task', 'invalid cron expr here', callback )).toThrow();
            expect(() => timer.set( 'task', '0 12 32 * *', callback )).toThrow();
            expect(() => timer.set( 'task', '0-1-2 12 * * *', callback )).toThrow();
            expect(() => timer.set( 'task', '0 12 * * mon-wed-fri', callback )).toThrow();
        });
    });

    describe( 'Async retry policy', () =>
    {
        beforeEach(() =>
        {
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );
        });

        test( 'should retry on failure and eventually succeed if target success attempt is reached', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            let attempts = 0;
            const callback = vi.fn(() =>
            {
                attempts++;

                if( attempts < 3 )
                {
                    return Promise.reject( new Error( 'Failing' ));
                }

                return Promise.resolve( 'Success' );
            });

            timer.set( 'retryTask', 500, callback, {
                retry : {
                    attempts : 3,
                    delay    : 100,
                    backoff  : 'constant'
                }
            });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 100 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 100 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 1000 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
        });

        test( 'should support exponential backoff on retries', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn(() => Promise.reject( new Error( 'Always failing' )));

            timer.set( 'retryTask', 500, callback, {
                retry : {
                    attempts : 3,
                    delay    : 100,
                    backoff  : 'exponential'
                }
            });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 99 );

            expect( callback ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 1 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 199 );

            expect( callback ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 1 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 1000 );

            expect( callback ).toHaveBeenCalledTimes( 4 );
        });

        test( 'should clone retry options to prevent external mutations from affecting the timer', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn(() => Promise.reject( new Error( 'Failing' )));
            const retryOpts = { attempts : 3, delay : 100, backoff : 'constant' as const };

            timer.set( 'retryTask', 500, callback, { retry : retryOpts });

            retryOpts.attempts = 0;
            retryOpts.delay = 0;

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            vi.advanceTimersByTime( 100 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();
        });

        test( 'should reschedule interval/cron tasks after all retry attempts fail', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn(() => Promise.reject( new Error( 'Always failing' )));

            timer.set( 'intervalRetryTask', 500, callback, {
                interval : 1000,
                retry    : {
                    attempts : 2,
                    delay    : 100,
                    backoff  : 'constant'
                }
            });

            // 1. Initial execution at 500ms (fails, 1st retry scheduled for 600ms)
            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            // 2. 1st retry execution at 600ms (fails, 2nd retry scheduled for 700ms)
            vi.advanceTimersByTime( 100 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();

            // 3. 2nd retry execution at 700ms (fails, retries exhausted, next interval scheduled for 1700ms)
            vi.advanceTimersByTime( 100 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
            await Promise.resolve();
            await Promise.resolve();

            // 4. Advance time to 1699ms - should not have executed again yet
            vi.advanceTimersByTime( 999 );

            expect( callback ).toHaveBeenCalledTimes( 3 );

            // 5. Advance time to 1700ms - next interval execution occurs
            vi.advanceTimersByTime( 1 );

            expect( callback ).toHaveBeenCalledTimes( 4 );
        });

        test( 'should cap retry backoff deadline to initial attempt end + interval and skip retries if exceeded', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn(() => Promise.reject( new Error( 'Always failing' )));

            timer.set( 'intervalCapTask', 500, callback, {
                interval : 1000,
                retry    : {
                    attempts : 3,
                    delay    : 600,
                    backoff  : 'exponential'
                }
            });

            // 1. Initial execution at 500ms (fails, 1st retry scheduled for 1100ms)
            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            // 2. 1st retry execution at 1100ms (fails)
            // Attempt 2 backoff is 600 * 2 = 1200ms -> retryDeadline is 1100 + 1200 = 2300ms.
            // Next regular firing is 500 (initial end) + 1000 (interval) = 1500ms.
            // Since 2300 >= 1500, it should not retry at 2300ms but schedule at 1500ms instead.
            vi.advanceTimersByTime( 600 );

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();

            // 3. Advance to 1499ms - should not run
            vi.advanceTimersByTime( 399 );

            expect( callback ).toHaveBeenCalledTimes( 2 );

            // 4. Advance to 1500ms - next regular firing runs
            vi.advanceTimersByTime( 1 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
        });

        test( 'should cap retry backoff deadline to next cron execution time and skip retries if exceeded', async () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T11:59:00Z' ).getTime());

            const timer = new Timer();
            const callback = vi.fn(() => Promise.reject( new Error( 'Always failing' )));

            timer.set( 'cronCapTask', '* * * * *', callback, {
                retry : {
                    attempts : 3,
                    delay    : 45000,
                    backoff  : 'exponential'
                }
            });

            vi.advanceTimersByTime( 60000 ); // Advance to 12:00:00

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            // 2. 1st retry execution at 12:00:45 (fails)
            // Attempt 2 backoff is 45s * 2 = 90s -> retryDeadline is 12:00:45 + 90s = 12:02:15.
            // Next regular cron is 12:01:00.
            // Since 12:02:15 >= 12:01:00, it should skip retry and schedule at 12:01:00.
            vi.advanceTimersByTime( 45000 ); // Advance to 12:00:45

            expect( callback ).toHaveBeenCalledTimes( 2 );
            await Promise.resolve();
            await Promise.resolve();

            // 3. Advance to 12:00:59 - should not run
            vi.advanceTimersByTime( 14000 );

            expect( callback ).toHaveBeenCalledTimes( 2 );

            // 4. Advance to 12:01:00 - next regular cron execution runs
            vi.advanceTimersByTime( 1000 );

            expect( callback ).toHaveBeenCalledTimes( 3 );
        });

        test( 'should allow turning off retry attempt by passing retry: null when constructor has default retry configured', async () =>
        {
            vi.setSystemTime( 0 );

            const defaultRetry = { attempts : 3, delay : 100, backoff : 'constant' as const };
            const timer = new Timer({ retry : defaultRetry });
            const callback = vi.fn(() => Promise.reject( new Error( 'Failing' )));

            // Schedule task1 with retry explicitly set to null
            timer.set( 'noRetryTask', 500, callback, { retry : null });

            vi.advanceTimersByTime( 500 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            // Advance further to see that it did NOT retry
            vi.advanceTimersByTime( 500 );
            expect( callback ).toHaveBeenCalledTimes( 1 );

            timer.destroy();
        });
    });

    describe( 'Timezone-aware Cron scheduling', () =>
    {
        test( 'should throw an error for unknown timezone', () =>
        {
            expect(() => getNextCronDate( '* * * * *', new Date(), 'Invalid/Zone' )).toThrowError( 'Invalid timezone: Invalid/Zone' );
        });

        test( 'should calculate next cron date in UTC', () =>
        {
            const baseDate = new Date( '2026-06-20T00:00:00Z' );
            const next = getNextCronDate( '0 12 * * *', baseDate, 'UTC' );

            expect( next.getUTCHours()).toBe( 12 );
            expect( next.getUTCMinutes()).toBe( 0 );
        });

        test( 'should calculate next cron date in America/New_York', () =>
        {
            const baseDate = new Date( '2026-06-20T12:00:00Z' );
            const next = getNextCronDate( '0 12 * * *', baseDate, 'America/New_York' );

            const formatter = new Intl.DateTimeFormat( 'en-US', {
                timeZone : 'America/New_York',
                hour     : 'numeric',
                hour12   : false
            });

            expect( formatter.format( next )).toBe( '12' );
        });

        test( 'should schedule and trigger timer using timezone', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T12:00:00Z' ));

            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'tzTask', '0 12 * * *', callback, { timezone : 'America/New_York' });

            vi.advanceTimersByTime( 3 * 3600 * 1000 );

            expect( callback ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 1 * 3600 * 1000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
        });
    });

    describe( 'Clock drift wake-from-sleep', () =>
    {
        test( 'should run overdue task immediately if system clock jumps significantly', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const callback = vi.fn();

            timer.set( 'task1', 50000, callback );

            vi.setSystemTime( 120000 );

            vi.advanceTimersByTime( 60000 );

            expect( callback ).toHaveBeenCalledTimes( 1 );
        });
    });

    describe( 'Specific Timer Pause and Resume', () =>
    {
        test( 'should pause specific timer', () =>
        {
            const timer = new Timer();
            const cb1 = vi.fn();
            const cb2 = vi.fn();

            timer.set( 'task1', 500, cb1 );
            timer.set( 'task2', 800, cb2 );

            const paused = timer.pause( 'task1' );

            expect( paused ).toBe( true );

            vi.advanceTimersByTime( 1000 );

            expect( cb1 ).not.toHaveBeenCalled();
            expect( cb2 ).toHaveBeenCalledTimes( 1 );
        });

        test( 'should resume specific paused timer', () =>
        {
            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'task1', 500, cb );
            timer.pause( 'task1' );

            vi.advanceTimersByTime( 600 );

            expect( cb ).not.toHaveBeenCalled();

            const resumed = timer.resume( 'task1' );

            expect( resumed ).toBe( true );

            vi.advanceTimersByTime( 50 );

            expect( cb ).toHaveBeenCalledTimes( 1 );
        });

        test( 'should unpause and reschedule on set()', () =>
        {
            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'task1', 500, cb );
            timer.pause( 'task1' );

            timer.set( 'task1', 800, cb );

            vi.advanceTimersByTime( 750 );

            expect( cb ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 100 );

            expect( cb ).toHaveBeenCalledTimes( 1 );
        });
    });

    describe( 'Global static pause and resume', () =>
    {
        test( 'should pause and resume all instances globally without overwriting specific pauses', () =>
        {
            vi.setSystemTime( 0 );

            const t1 = new Timer( 't1' );
            const t2 = new Timer( 't2' );
            const cb1 = vi.fn();
            const cb2 = vi.fn();

            t1.set( 'task1', 500, cb1 );
            t2.set( 'task2', 500, cb2 );

            t1.pause();
            Timer.pause();

            vi.advanceTimersByTime( 600 );

            expect( cb1 ).not.toHaveBeenCalled();
            expect( cb2 ).not.toHaveBeenCalled();

            Timer.resume();

            vi.advanceTimersByTime( 50 );

            expect( cb1 ).not.toHaveBeenCalled();
            expect( cb2 ).toHaveBeenCalledTimes( 1 );

            t1.resume();
            vi.advanceTimersByTime( 500 );

            expect( cb1 ).toHaveBeenCalledTimes( 1 );

            t1.destroy();
            t2.destroy();
        });

        test( 'should keep instances paused during global pause even if individual resume is called', () =>
        {
            vi.setSystemTime( 0 );

            const t1 = new Timer( 't1' );
            const cb = vi.fn();

            t1.set( 'task', 500, cb );

            Timer.pause();

            vi.advanceTimersByTime( 600 );

            expect( cb ).not.toHaveBeenCalled();

            t1.resume();

            vi.advanceTimersByTime( 50 );

            expect( cb ).not.toHaveBeenCalled();

            Timer.resume();

            vi.advanceTimersByTime( 500 );

            expect( cb ).toHaveBeenCalledTimes( 1 );

            t1.destroy();
        });
    });

    describe( 'Introspection APIs', () =>
    {
        test( 'should verify has() and ids() correctly reflect active timers', () =>
        {
            const timer = new Timer();

            expect( timer.has( 'task1' )).toBe( false );
            expect( timer.ids()).toEqual([]);

            timer.set( 'task1', 500, () => {});
            timer.set( 'task2', 1000, () => {});

            expect( timer.has( 'task1' )).toBe( true );
            expect( timer.has( 'task2' )).toBe( true );
            expect( timer.has( 'nonexistent' )).toBe( false );
            expect( timer.ids().sort()).toEqual([ 'task1', 'task2' ]);

            timer.unset( 'task1' );

            expect( timer.has( 'task1' )).toBe( false );
            expect( timer.has( 'task2' )).toBe( true );
            expect( timer.ids()).toEqual([ 'task2' ]);
        });
    });

    describe( 'Retry Jitter', () =>
    {
        test( 'should apply ±10% automatic jitter to retries', async () =>
        {
            // Test minimum jitter (-10%): Math.random() = 0.0 -> delay is 900ms
            {
                vi.spyOn( Math, 'random' ).mockReturnValue( 0.0 );
                vi.setSystemTime( 0 );

                const timer = new Timer();
                const callback = vi.fn(() => Promise.reject( new Error( 'Failing' )));

                timer.set( 'retryJitterTask', 500, callback, {
                    retry : {
                        attempts : 1,
                        delay    : 1000,
                        backoff  : 'constant'
                    }
                });

                vi.advanceTimersByTime( 500 );

                expect( callback ).toHaveBeenCalledTimes( 1 );
                await Promise.resolve();
                await Promise.resolve();

                vi.advanceTimersByTime( 899 );

                expect( callback ).not.toHaveBeenCalledTimes( 2 );

                vi.advanceTimersByTime( 1 );

                expect( callback ).toHaveBeenCalledTimes( 2 );
                timer.destroy();
            }

            // Test maximum jitter (+10%): Math.random() = 0.9999 -> delay is approx 1100ms
            {
                vi.spyOn( Math, 'random' ).mockReturnValue( 0.9999 );
                vi.setSystemTime( 0 );

                const timer = new Timer();
                const callback = vi.fn(() => Promise.reject( new Error( 'Failing' )));

                timer.set( 'retryJitterTask', 500, callback, {
                    retry : {
                        attempts : 1,
                        delay    : 1000,
                        backoff  : 'constant'
                    }
                });

                vi.advanceTimersByTime( 500 );

                expect( callback ).toHaveBeenCalledTimes( 1 );
                await Promise.resolve();
                await Promise.resolve();

                vi.advanceTimersByTime( 1099 );

                expect( callback ).not.toHaveBeenCalledTimes( 2 );

                vi.advanceTimersByTime( 1 );

                expect( callback ).toHaveBeenCalledTimes( 2 );
                timer.destroy();
            }
        });
    });

    describe( 'Expiry validation', () =>
    {
        test( 'should throw an error if expires is <= MAX_TIMEOUT_MS', () =>
        {
            const timer = new Timer();

            expect(() => timer.set( 'task1', 500, () => {}, { expires : 1000 })).toThrowError( 'Expiry time must be an absolute timestamp or Date.' );

            timer.set( 'task1', 500, () => {});

            expect(() => timer.postpone( 'task1', 500, { expires : 1000 })).toThrowError( 'Expiry time must be an absolute timestamp or Date.' );
        });

        test( 'should not schedule the timer and should remove existing one if expires is in the past', () =>
        {
            const baseTime = 2000000000000;
            vi.setSystemTime( baseTime );

            const timer = new Timer();
            const cb = vi.fn();

            // Set a timer that is already expired
            timer.set( 'task1', baseTime + 1000, cb, { expires : baseTime - 1000 });

            expect( timer.has( 'task1' )).toBe( false );

            // Set a valid timer
            timer.set( 'task1', baseTime + 1000, cb, { expires : baseTime + 2000 });

            expect( timer.has( 'task1' )).toBe( true );

            // Update with an expired expires value
            timer.set( 'task1', baseTime + 1000, cb, { expires : baseTime - 500 });

            expect( timer.has( 'task1' )).toBe( false );
        });

        test( 'should remove timer and return false in postpone() if expires is in the past', () =>
        {
            const baseTime = 2000000000000;
            vi.setSystemTime( baseTime );

            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'task1', baseTime + 1000, cb );

            expect( timer.has( 'task1' )).toBe( true );

            const postponed = timer.postpone( 'task1', baseTime + 2000, { expires : baseTime - 500 });

            expect( postponed ).toBe( false );
            expect( timer.has( 'task1' )).toBe( false );
        });
    });

    describe( 'Additional Coverage', () =>
    {
        test( 'should calculate next regular firing for synchronous interval task on retry', () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 ); // jitter is 0

            const timer = new Timer();
            const callback = vi.fn(() => { throw new Error( 'Sync error' ) });

            timer.set( 'syncIntervalRetryTask', 500, callback, {
                interval : 1000,
                retry    : {
                    attempts : 2,
                    delay    : 100,
                    backoff  : 'constant'
                }
            });

            vi.advanceTimersByTime( 500 );
            expect( callback ).toHaveBeenCalledTimes( 1 );

            // Advance to retry time (500 + 100 = 600)
            vi.advanceTimersByTime( 100 );
            expect( callback ).toHaveBeenCalledTimes( 2 );

            timer.destroy();
        });

        test( 'should update existing active timer deadline on set()', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'updateTask', 500, cb );
            timer.set( 'updateTask', 800, cb ); // updates the existing active task

            vi.advanceTimersByTime( 600 );
            expect( cb ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 200 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            timer.destroy();
        });

        test( 'should return false on pause/resume if task not found or already in target state', () =>
        {
            const timer = new Timer();

            expect( timer.pause( 'nonexistent' )).toBe( false );
            expect( timer.resume( 'nonexistent' )).toBe( false );

            timer.set( 'task', 500, vi.fn());
            expect( timer.resume( 'task' )).toBe( false ); // already running
            timer.pause( 'task' );
            expect( timer.pause( 'task' )).toBe( false ); // already paused

            timer.destroy();
        });

        test( 'should calculate next cron date in timezone with DOM and DOW restrictions', () =>
        {
            const baseDate = new Date( '2026-06-20T12:00:00Z' ); // 2026-06-20 is Saturday
            // 1. DOW restriction: schedule only on Sunday (0) or Monday (1)
            const nextSun = getNextCronDate( '0 12 * * 0,1', baseDate, 'America/New_York' );
            expect( nextSun.getUTCDay()).toBe( 0 ); // Sunday

            // 2. DOM restriction: schedule only on the 25th of the month
            const next25 = getNextCronDate( '0 12 25 * *', baseDate, 'America/New_York' );
            expect( next25.getUTCDate()).toBe( 25 );
        });

        test( 'should union-match DOM and DOW restrictions in non-timezone cron', () =>
        {
            const baseDate = new Date( '2026-06-20T12:00:00Z' ); // June 20, 2026 is Saturday
            // Schedule on the 22nd (Monday) OR on any Wednesday (3)
            const next = getNextCronDate( '0 12 22 * 3', baseDate );
            expect( next.getUTCDate()).toBe( 22 ); // June 22 matches DOM
        });

        test( 'should throw if no matching cron date is found within 5 years', () =>
        {
            const baseDate = new Date( '2026-06-20T12:00:00Z' );
            expect(() => getNextCronDate( '0 12 30 2 *', baseDate )).toThrowError( 'No matching execution date found within 5 years.' );
        });

        test( 'should accept Date object with offset in normalize()', () =>
        {
            vi.setSystemTime( 0 );
            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'dateTask', new Date( 1000 ), cb, { offset : 100 });

            vi.advanceTimersByTime( 1099 );
            expect( cb ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 1 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            timer.destroy();
        });

        test( 'should fallback to toISOString when cloning custom date-like object throws in normalize()', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T11:59:59Z' ).getTime());
            const timer = new Timer();
            const cb = vi.fn();

            const customDate = {
                constructor : null,
                toISOString : () => '2026-06-20T12:00:00Z'
            };

            timer.set( 'customDateTask', customDate as any, cb );

            vi.advanceTimersByTime( 999 );
            expect( cb ).not.toHaveBeenCalled();

            vi.advanceTimersByTime( 1 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            timer.destroy();
        });

        test( 'should not do retries or reschedule if timer is set again inside callback with different values', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const cb = vi.fn(({ id }) =>
            {
                // Call set again inside the callback to reschedule (relative delay 700ms, absolute 1200ms)
                timer.set( id, 700, cb );

                return Promise.reject( new Error( 'Failing' ));
            });

            // Set with retry policy and interval
            timer.set( 'task1', 500, cb, {
                interval : 1000,
                retry    : { attempts : 3, delay : 100 }
            });

            vi.advanceTimersByTime( 500 );
            expect( cb ).toHaveBeenCalledTimes( 1 );
            await Promise.resolve();
            await Promise.resolve();

            // Advance to 600 - under old code, it would have retried.
            // Under new code, it should NOT retry at 600.
            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // Advance to 1200 - the new set deadline should trigger
            vi.advanceTimersByTime( 600 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            timer.destroy();
        });

        test( 'should correctly infer callback data type parameter from options.data', () =>
        {
            const timer = new Timer();

            interface CustomData
            {
                foo : string
                bar : number
            }

            const data: CustomData = { foo : 'hello', bar : 123 };

            timer.set( 'inferTask', 500, ({ id, data: ctxData }) =>
            {
                const fooVal: string = ctxData.foo;
                const barVal: number = ctxData.bar;

                expect( id ).toBe( 'inferTask' );
                expect( fooVal ).toBe( 'hello' );
                expect( barVal ).toBe( 123 );
            }, { data });

            vi.advanceTimersByTime( 500 );
            timer.destroy();
        });

        test( 'should verify reschedule exception deletes task when next execution throws reschedule error', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const cb = vi.fn();

            // Set succeeds initially with mock returning a deadline at 1000ms
            shouldMockRescheduleError = false;
            timer.set( 'tooFarTask', 'trigger-reschedule-error', cb );
            expect( timer.has( 'tooFarTask' )).toBe( true );

            // Enable reschedule error mock
            shouldMockRescheduleError = true;

            // Advance time to 1000ms to run the timer
            vi.advanceTimersByTime( 1000 );

            // Callback should be executed
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // Reschedule should throw error internally, deleting the task from the index
            expect( timer.has( 'tooFarTask' )).toBe( false );

            timer.destroy();
        });

        test( 'should support DOW L qualifier (last day of week of month)', () =>
        {
            // Friday, June 26, 2026 is the last Friday of June 2026.
            const baseDate = new Date( '2026-06-20T12:00:00Z' );
            const next = getNextCronDate( '0 12 * * 5L', baseDate );

            expect( next.getUTCDate()).toBe( 26 );
            expect( next.getUTCDay()).toBe( 5 ); // Friday
        });

        test( 'should handle timezone-aware cron with non-matching starting month', () =>
        {
            // Start in June (month 6). Cron is only for December (month 12).
            const baseDate = new Date( '2026-06-20T12:00:00Z' );
            const next = getNextCronDate( '0 12 * 12 *', baseDate, 'America/New_York' );

            expect( next.getUTCMonth()).toBe( 11 ); // December (0-indexed)
        });

        test( 'should union-match DOM and DOW in timezone-aware cron when both restricted', () =>
        {
            // June 20, 2026 is Saturday (6).
            // Cron runs on 15th OR any Friday (5).
            // Next Friday is June 26. Next 15th is July 15.
            // So next execution should be June 26.
            const baseDate = new Date( '2026-06-20T12:00:00Z' );
            const next = getNextCronDate( '0 12 15 * 5', baseDate, 'America/New_York' );

            expect( next.getUTCDate()).toBe( 26 );
        });

        test( 'should preserve digit 7 across minutes, hours, DOM, and DOW ranges/qualifiers', () =>
        {
            const baseDate = new Date( '2026-06-01T00:00:00Z' );

            // Minute 7, Hour 17, DOM 7
            const nextDom7 = getNextCronDate( '7 17 7 * *', baseDate, 'UTC' );
            expect( nextDom7.getUTCMinutes()).toBe( 7 );
            expect( nextDom7.getUTCHours()).toBe( 17 );
            expect( nextDom7.getUTCDate()).toBe( 7 );

            // Step */7 in minutes
            const nextStep7 = getNextCronDate( '*/7 * * * *', new Date( '2026-06-01T00:01:00Z' ), 'UTC' );
            expect( nextStep7.getUTCMinutes()).toBe( 7 );

            // DOW 1-7 and mon-sun ranges, 7L, and 7#2
            const nextDowRange = getNextCronDate( '0 12 * * 1-7', new Date( '2026-06-06T12:00:00Z' ), 'UTC' );
            expect( nextDowRange.getUTCDay()).toBe( 0 ); // Sunday June 7

            const nextMonSun = getNextCronDate( '0 12 * * mon-sun', new Date( '2026-06-06T12:00:00Z' ), 'UTC' );
            expect( nextMonSun.getUTCDay()).toBe( 0 );

            const next7L = getNextCronDate( '0 12 * * 7L', new Date( '2026-06-01T00:00:00Z' ), 'UTC' );
            expect( next7L.getUTCDay()).toBe( 0 );
            expect( next7L.getUTCDate()).toBe( 28 );

            const next7Hash2 = getNextCronDate( '0 12 * * 7#2', new Date( '2026-06-01T00:00:00Z' ), 'UTC' );
            expect( next7Hash2.getUTCDay()).toBe( 0 );
            expect( next7Hash2.getUTCDate()).toBe( 14 );
        });

        test( 'should handle 31W on Sunday, LW on weekday, and wildcard items inside comma lists', () =>
        {
            // May 31, 2026 is Sunday -> 31W should return Friday May 29
            const next31W = getNextCronDate( '0 12 31W * *', new Date( '2026-05-01T00:00:00Z' ), 'UTC' );
            expect( next31W.getUTCDate()).toBe( 29 );

            // June 30, 2026 is Tuesday (weekday) -> LW should return June 30
            const nextLWWeekday = getNextCronDate( '0 12 LW * *', new Date( '2026-06-01T00:00:00Z' ), 'UTC' );
            expect( nextLWWeekday.getUTCDate()).toBe( 30 );

            // Wildcard inside comma-separated DOM and DOW lists
            const nextWildcardList = getNextCronDate( '0 12 *,1 * *,1', new Date( '2026-06-01T00:00:00Z' ), 'UTC' );
            expect( nextWildcardList.getUTCDate()).toBe( 1 );

            const nextDowWildcardList = getNextCronDate( '0 12 * * *,1', new Date( '2026-06-01T00:00:00Z' ), 'UTC' );
            expect( nextDowWildcardList.getUTCDate()).toBe( 1 );
        });

        test( 'should reject invalid cron qualifiers, floats, and malformed tokens', () =>
        {
            const baseDate = new Date( '2026-06-01T00:00:00Z' );

            expect(() => getNextCronDate( '1.5-2.5 * * * *', baseDate )).toThrowError( 'Invalid range.' );
            expect(() => getNextCronDate( '-5 * * * *', baseDate )).toThrowError( 'Invalid range.' );
            expect(() => getNextCronDate( '5abc * * * *', baseDate )).toThrowError( 'Value out of bounds.' );
            expect(() => getNextCronDate( '*/5/2 * * * *', baseDate )).toThrowError( 'Invalid step value.' );
            expect(() => getNextCronDate( '0 12 0W * *', baseDate )).toThrowError( 'Invalid nearest weekday value.' );
            expect(() => getNextCronDate( '0 12 32W * *', baseDate )).toThrowError( 'Invalid nearest weekday value.' );
            expect(() => getNextCronDate( '0 12 w * *', baseDate )).toThrowError( 'Invalid nearest weekday value.' );
            expect(() => getNextCronDate( '0 12 * * 9L', baseDate )).toThrowError( 'Invalid last weekday of month value.' );
            expect(() => getNextCronDate( '0 12 * * l', baseDate )).toThrowError( 'Invalid last weekday of month value.' );
            expect(() => getNextCronDate( '0 12 * * 5#0', baseDate )).toThrowError( 'Invalid nth weekday of month value.' );
            expect(() => getNextCronDate( '0 12 * * 5#6', baseDate )).toThrowError( 'Invalid nth weekday of month value.' );
            expect(() => getNextCronDate( '0 12 * * 9#2', baseDate )).toThrowError( 'Invalid nth weekday of month value.' );
            expect(() => getNextCronDate( '0 12 * * 5#1#2', baseDate )).toThrowError( 'Invalid nth weekday of month value.' );
        });

        test( 'should handle DST spring-forward and fall-back transitions without infinite loops', () =>
        {
            // Spring-forward in America/New_York on 2026-03-08 (02:00-02:59 skipped)
            const springStart = new Date( '2026-03-08T05:00:00Z' ); // 00:00 EST
            const next3am = getNextCronDate( '0 3 * * *', springStart, 'America/New_York' );
            expect( next3am.toISOString()).toBe( '2026-03-08T07:00:00.000Z' ); // 03:00 EDT

            // Starting at 01:59 EST right before spring-forward gap
            const rightBeforeGap = new Date( '2026-03-08T06:59:00Z' );
            const nextMinuteAcrossGap = getNextCronDate( '* * * * *', rightBeforeGap, 'America/New_York' );
            expect( nextMinuteAcrossGap.toISOString()).toBe( '2026-03-08T07:00:00.000Z' );

            // Fall-back in America/New_York on 2026-11-01 (01:00-01:59 repeated; second occurrence is 06:00Z-06:59Z)
            const duringSecondOccurrence = new Date( '2026-11-01T06:10:00Z' ); // 01:10 EST
            const nextInRepeatedHour = getNextCronDate( '* * * * *', duringSecondOccurrence, 'America/New_York' );
            expect( nextInRepeatedHour.toISOString()).toBe( '2026-11-01T06:11:00.000Z' );

            // Cron targeting the skipped spring-forward hour (02:00) from 01:30 EST
            const beforeSkippedHour = new Date( '2026-03-08T06:30:00Z' ); // 01:30 EST
            const nextSkipped2am = getNextCronDate( '0 2 * * *', beforeSkippedHour, 'America/New_York' );
            expect( nextSkipped2am.toISOString()).toBe( '2026-03-09T06:00:00.000Z' ); // Next day 02:00 EDT

            // Month wrap-around to next year in both timezone and local modes, and whitespace cache hit
            const nextJanTz = getNextCronDate( '0 0 1 1 *', new Date( '2026-06-15T00:00:00Z' ), 'UTC' );
            expect( nextJanTz.toISOString()).toBe( '2027-01-01T00:00:00.000Z' );
            const nextJanLocal = getNextCronDate( '  0   0 1 1 *  ', new Date( '2026-06-15T00:00:00Z' ));
            expect( nextJanLocal.getFullYear()).toBe( 2027 );
        });

        test( 'should evict oldest entries when cronCache and formatters exceed capacity', () =>
        {
            const baseDate = new Date( '2026-06-01T00:00:00Z' );

            // Fill and overflow cronCache (> 1000 unique cron expressions)
            for( let h = 0; h < 20; h++ )
            {
                for( let m = 0; m < 55; m++ )
                {
                    getNextCronDate( `${m} ${h} * * *`, baseDate );
                }
            }

            // Fill and overflow formatters (> 50 unique valid timezones)
            const zones = Intl.supportedValuesOf( 'timeZone' ).slice( 0, 55 );

            for( const zone of zones )
            {
                getNextCronDate( '0 12 * * *', baseDate, zone );
            }

            expect( getNextCronDate( '0 0 * * *', baseDate, 'UTC' )).toBeInstanceOf( Date );
        });

        test( 'should stop and remove repeating interval/cron tasks once expires is reached', async () =>
        {
            const baseTime = 2000000000000;
            vi.setSystemTime( baseTime );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const timer = new Timer();
            const cb = vi.fn();

            // Runs at +100ms and +200ms, expires at +250ms (so +300ms should not be scheduled)
            timer.set( 'expiringInterval', 100, cb,
                {
                    interval : 100,
                    expires  : baseTime + 250
                });

            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 1 );
            expect( timer.has( 'expiringInterval' )).toBe( true );

            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 2 );
            expect( timer.has( 'expiringInterval' )).toBe( false );

            // Also verify retry deadline exceeding expires removes the task
            const failCb = vi.fn(() => Promise.reject( new Error( 'fail' )));
            timer.set( 'expiringRetry', 100, failCb,
                {
                    expires : baseTime + 400,
                    retry   : { attempts : 3, delay : 200, backoff : 'constant' }
                });

            vi.advanceTimersByTime( 100 ); // now at baseTime + 300; retry would be at +500 (> +400)
            await Promise.resolve();
            await Promise.resolve();

            expect( failCb ).toHaveBeenCalledTimes( 1 );
            expect( timer.has( 'expiringRetry' )).toBe( false );

            timer.destroy();
        });

        test( 'should maintain correct min-heap ordering when updating tasks while paused', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const order: string[] = [];

            timer.set( 'a', 100, () => order.push( 'a' ));
            timer.set( 'b', 200, () => order.push( 'b' ));

            timer.pause();
            timer.postpone( 'a', 500 );
            timer.set( 'c', 300, () => order.push( 'c' ));
            timer.resume();

            vi.advanceTimersByTime( 200 );
            expect( order ).toEqual([ 'b' ]);

            vi.advanceTimersByTime( 100 );
            expect( order ).toEqual([ 'b', 'c' ]);

            vi.advanceTimersByTime( 200 );
            expect( order ).toEqual([ 'b', 'c', 'a' ]);

            timer.destroy();
        });

        test( 'should handle pausing and resuming an in-flight async task without duplicate executions', async () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            let resolveFirst: () => void = () => {};
            const cb = vi.fn(() => new Promise<void>(( r ) => { resolveFirst = r }));

            timer.set( 'asyncPauseTask', 100, cb, { interval : 100 });

            // 1. Trigger first run at 100ms
            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // 2. Pause and immediately resume while still in-flight: must NOT fire a concurrent run
            expect( timer.pause( 'asyncPauseTask' )).toBe( true );
            expect( timer.resume( 'asyncPauseTask' )).toBe( true );

            vi.advanceTimersByTime( 50 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // 3. Pause again while still in-flight, then resolve the first run
            expect( timer.pause( 'asyncPauseTask' )).toBe( true );
            resolveFirst();
            await Promise.resolve();

            // Must stay paused even after interval passes
            vi.advanceTimersByTime( 500 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // 4. Resume after settle -> should schedule and fire once
            expect( timer.resume( 'asyncPauseTask' )).toBe( true );
            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            timer.destroy();
        });

        test( 'should stop dispatching remaining due tasks if a callback pauses the timer', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const cb2 = vi.fn();

            timer.set( 't1', 100, () => { timer.pause() });
            timer.set( 't2', 100, cb2 );

            vi.advanceTimersByTime( 100 );

            expect( cb2 ).not.toHaveBeenCalled();

            timer.resume();
            vi.advanceTimersByTime( 10 );

            expect( cb2 ).toHaveBeenCalledTimes( 1 );

            timer.destroy();
        });

        test( 'should retry when synchronous callback throws a falsy value and wait for retry delay', () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const timer = new Timer();
            const cb = vi.fn(() => { throw '' });

            timer.set( 'falsyThrowTask', 100, cb,
                {
                    retry : { attempts : 2, delay : 10, backoff : 'constant' }
                });

            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 10 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 10 );
            expect( cb ).toHaveBeenCalledTimes( 3 );

            // Default retry delay (1000ms) when delay is omitted, and retry with attempts omitted
            const defaultDelayCb = vi.fn(() => { throw new Error( 'fail' ) });
            timer.set( 'defaultDelayTask', 100, defaultDelayCb, { retry : { attempts : 1 } });
            timer.set( 'zeroAttemptsTask', 100, defaultDelayCb, { retry : {} });

            vi.advanceTimersByTime( 100 );
            expect( defaultDelayCb ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 1000 );
            expect( defaultDelayCb ).toHaveBeenCalledTimes( 3 );

            timer.destroy();
        });

        test( 'should validate deadlines and safely handle non-positive intervals, offsets, and retry options', () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const defaultRetry = { attempts : 2, delay : 50, backoff : 'constant' as const };
            const timer = new Timer({ retry : defaultRetry });

            // Mutating original constructor retry object must not affect timer
            defaultRetry.attempts = 0;

            expect(() => timer.set( 'bad', NaN, () => {})).toThrowError( 'Invalid deadline.' );
            expect(() => timer.set( 'bad', new Date( 'invalid' ), () => {})).toThrowError( 'Invalid deadline.' );
            expect(() => timer.set( 'bad', {} as any, () => {})).toThrowError( 'Invalid deadline.' );
            expect(() => timer.set( 'bad', null as any, () => {})).toThrowError( 'Invalid deadline.' );

            // Non-positive interval (e.g. 0) and non-finite offset (NaN) are safely treated as one-off / 0 offset without throwing
            const onceCb = vi.fn();
            timer.set( 'onceWithZeroInterval', 100, onceCb, { interval : 0, offset : NaN, retry : null });
            vi.advanceTimersByTime( 100 );
            expect( onceCb ).toHaveBeenCalledTimes( 1 );
            expect( timer.has( 'onceWithZeroInterval' )).toBe( false );

            // Set a valid task, pause it, and postpone it with updated retry/timezone options
            let count = 0;
            const cb = vi.fn(() =>
            {
                count++;

                if( count === 1 ){ throw new Error( 'fail once' ) }
            });

            timer.set( 'postponeOptsTask', 100, cb );
            timer.pause( 'postponeOptsTask' );

            expect(() => timer.postpone( 'postponeOptsTask', 200, { timezone : 'Invalid/Zone' })).toThrowError( 'Invalid timezone: Invalid/Zone' );

            expect( timer.postpone( 'postponeOptsTask', 200, { timezone : 'UTC', retry : { attempts : 1, delay : 50 } })).toBe( true );
            timer.resume( 'postponeOptsTask' );

            vi.advanceTimersByTime( 200 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 50 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            // Postpone with retry: null and when task is currently in-flight
            let resolveAsync: () => void = () => {};
            timer.set( 'inFlightPostpone', 100, () => new Promise<void>(( r ) => { resolveAsync = r }));
            vi.advanceTimersByTime( 100 );
            expect( timer.postpone( 'inFlightPostpone', 300, { retry : null })).toBe( true );
            resolveAsync();

            timer.destroy();
        });

        test( 'should handle cron reschedule error during initial retry calculation', () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const timer = new Timer();
            const cb = vi.fn(() => { throw new Error( 'fail' ) });

            shouldMockRescheduleError = false;
            timer.set( 'cronRetryErrTask', 'trigger-reschedule-error', cb,
                {
                    retry : { attempts : 1, delay : 100, backoff : 'constant' }
                });

            shouldMockRescheduleError = true;

            vi.advanceTimersByTime( 1000 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 100 );
            expect( cb ).toHaveBeenCalledTimes( 2 );
            expect( timer.has( 'cronRetryErrTask' )).toBe( false );

            shouldMockRescheduleError = false;
            timer.destroy();
        });

        test( 'should handle midnight DST spring-forward transitions without hanging', () =>
        {
            // America/Havana springs forward at 00:00 on 2026-03-08 (05:00Z -> 01:00 CDT)
            const havana = getNextCronDate( '0 12 * * *', new Date( '2026-03-08T04:30:00Z' ), 'America/Havana' );
            expect( havana.toISOString()).toBe( '2026-03-08T16:00:00.000Z' );

            // America/Santiago springs forward at 00:00 on 2026-09-06 (04:00Z -> 01:00 CLST)
            const santiago = getNextCronDate( '0 12 * * *', new Date( '2026-09-06T03:30:00Z' ), 'America/Santiago' );
            expect( santiago.toISOString()).toBe( '2026-09-06T15:00:00.000Z' );

            // Atlantic/Azores springs forward at 00:00 on 2026-03-29 (01:00Z -> 01:00 AZOST)
            const azores = getNextCronDate( '0 12 * * *', new Date( '2026-03-29T00:30:00Z' ), 'Atlantic/Azores' );
            expect( azores.toISOString()).toBe( '2026-03-29T12:00:00.000Z' );

            // Cron targeting the skipped 00:00 midnight hour in Havana advances to next day
            const havanaMidnight = getNextCronDate( '0 0 * * *', new Date( '2026-03-08T04:30:00Z' ), 'America/Havana' );
            expect( havanaMidnight.toISOString()).toBe( '2026-03-09T04:00:00.000Z' );
        });

        test( 'should handle DST fall-back transitions consistently across UTC+ and UTC- timezones', () =>
        {
            // Europe/Prague fall-back on 2026-10-25: 02:00 CEST (00:00Z) then 02:00 CET (01:00Z)
            const pragueFirst = getNextCronDate( '0 2 * * *', new Date( '2026-10-24T22:30:00Z' ), 'Europe/Prague' );
            expect( pragueFirst.toISOString()).toBe( '2026-10-25T00:00:00.000Z' );

            const pragueNext = getNextCronDate( '0 2 * * *', pragueFirst, 'Europe/Prague' );
            expect( pragueNext.toISOString()).toBe( '2026-10-26T01:00:00.000Z' );

            // Europe/London fall-back on 2026-10-25: 01:00 BST (00:00Z) then 01:00 GMT (01:00Z)
            const londonFirst = getNextCronDate( '0 1 * * *', new Date( '2026-10-24T23:30:00Z' ), 'Europe/London' );
            expect( londonFirst.toISOString()).toBe( '2026-10-25T00:00:00.000Z' );

            const londonNext = getNextCronDate( '0 1 * * *', londonFirst, 'Europe/London' );
            expect( londonNext.toISOString()).toBe( '2026-10-26T01:00:00.000Z' );

            // America/New_York fall-back on 2026-11-01: 01:00 EDT (05:00Z) then 01:00 EST (06:00Z)
            const nyFirst = getNextCronDate( '0 1 * * *', new Date( '2026-11-01T04:30:00Z' ), 'America/New_York' );
            expect( nyFirst.toISOString()).toBe( '2026-11-01T05:00:00.000Z' );

            const nyNext = getNextCronDate( '0 1 * * *', nyFirst, 'America/New_York' );
            expect( nyNext.toISOString()).toBe( '2026-11-02T06:00:00.000Z' );

            // Mid-hour restricted cron starting late inside first occurrence skips the repeated hour
            const nyMid = getNextCronDate( '30 1 * * *', new Date( '2026-11-01T05:45:00Z' ), 'America/New_York' );
            expect( nyMid.toISOString()).toBe( '2026-11-02T06:30:00.000Z' );

            // Australia/Lord_Howe 30-min fall-back on 2026-04-05 (02:00+11 -> 01:30+10:30)
            const lh45First = getNextCronDate( '45 1 * * *', new Date( '2026-04-04T14:00:00Z' ), 'Australia/Lord_Howe' );
            expect( lh45First.toISOString()).toBe( '2026-04-04T14:45:00.000Z' );

            const lh45Next = getNextCronDate( '45 1 * * *', lh45First, 'Australia/Lord_Howe' );
            expect( lh45Next.toISOString()).toBe( '2026-04-05T15:15:00.000Z' );

            // 02:00 on Lord Howe fall-back day hits the non-ambiguous earlierOff check
            const lh2am = getNextCronDate( '0 2 * * *', new Date( '2026-04-04T14:00:00Z' ), 'Australia/Lord_Howe' );
            expect( lh2am.toISOString()).toBe( '2026-04-04T15:30:00.000Z' );

            // America/Havana fall-back at midnight 2026-11-01 (00:00 CDT 04:00Z -> 00:00 CST 05:00Z)
            const havanaFall = getNextCronDate( '0 0 * * *', new Date( '2026-11-01T04:00:00Z' ), 'America/Havana' );
            expect( havanaFall.toISOString()).toBe( '2026-11-02T05:00:00.000Z' );
        });

        test( 'should enforce word boundaries on month/DOW names and treat sun-sun as Sunday only', () =>
        {
            const base = new Date( '2026-06-01T00:00:00Z' ); // Monday

            expect(() => getNextCronDate( '0 12 * janfeb *', base, 'UTC' )).toThrow();
            expect(() => getNextCronDate( '0 12 * jan1 *', base, 'UTC' )).toThrow();
            expect(() => getNextCronDate( '0 12 * * sunmon', base, 'UTC' )).toThrow();
            expect(() => getNextCronDate( '0 12 * * sun5', base, 'UTC' )).toThrow();

            // sun-sun must match Sunday (June 7), NOT Monday (June 1)
            const sunSun = getNextCronDate( '0 12 * * sun-sun', base, 'UTC' );
            expect( sunSun.getUTCDay()).toBe( 0 );
            expect( sunSun.getUTCDate()).toBe( 7 );

            // Named DOW with L and # qualifiers still work
            const lastSun = getNextCronDate( '0 12 * * sunl', base, 'UTC' );
            expect( lastSun.getUTCDay()).toBe( 0 );
            expect( lastSun.getUTCDate()).toBe( 28 );

            const thirdFri = getNextCronDate( '0 12 * * fri#3', base, 'UTC' );
            expect( thirdFri.getUTCDay()).toBe( 5 );
            expect( thirdFri.getUTCDate()).toBe( 19 );

            const friSun = getNextCronDate( '0 12 * * fri-sun', base, 'UTC' );
            expect( friSun.getUTCDay()).toBe( 5 );
            expect( friSun.getUTCDate()).toBe( 5 );
        });

        test( 'should throw TypeError when callback is not a function', () =>
        {
            const timer = new Timer();

            expect(() => timer.set( 'bad', 100, null as any )).toThrow( TypeError );
            expect(() => timer.set( 'bad', 100, 'not-a-fn' as any )).toThrowError( 'Callback must be a function.' );

            timer.destroy();
        });

        test( 'should not double-fire synchronous interval timer when delayed by an exact multiple of interval', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const cb = vi.fn();

            timer.set( 'exactMultiple', 100, cb, { interval : 100 });

            // Delay dispatch until Date.now() is exactly 200ms (startTime=100 + 1*interval=100)
            const nowSpy = vi.spyOn( Date, 'now' ).mockReturnValue( 200 );
            vi.runOnlyPendingTimers();
            nowSpy.mockRestore();
            vi.setSystemTime( 200 );

            expect( cb ).toHaveBeenCalledTimes( 1 );
            expect( timer.next( 'exactMultiple' )).toBe( 300 );

            vi.advanceTimersByTime( 99 );
            expect( cb ).toHaveBeenCalledTimes( 1 );

            vi.advanceTimersByTime( 1 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            timer.destroy();
        });

        test( 'should reschedule in the future when a slow async retry finishes past nextRegularFiring', async () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const timer = new Timer();
            let rejectSecond: ( err: Error ) => void = () => {};
            let callCount = 0;

            const cb = vi.fn(() =>
            {
                callCount++;

                if( callCount === 1 ){ return Promise.reject( new Error( 'fail 1' )) }

                if( callCount === 2 )
                {
                    return new Promise<void>(( _r, rej ) => { rejectSecond = rej });
                }

                return Promise.resolve();
            });

            timer.set( 'slowRetry', 100, cb,
                {
                    interval : 100,
                    retry    : { attempts : 3, delay : 30, backoff : 'constant' }
                });

            // 1. Initial run at 100ms fails -> nextRegularFiring = 200, retry scheduled at 130
            vi.advanceTimersByTime( 100 );
            await Promise.resolve();
            await Promise.resolve();
            expect( cb ).toHaveBeenCalledTimes( 1 );

            // 2. Retry 1 runs at 130ms, takes 150ms (finishes at 280ms, past nextRegularFiring=200), and fails
            vi.advanceTimersByTime( 30 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            vi.setSystemTime( 280 );
            rejectSecond( new Error( 'fail 2' ));
            await Promise.resolve();
            await Promise.resolve();

            // Must schedule in the future at endTime + interval = 380, NOT immediately at 200
            expect( timer.next( 'slowRetry' )).toBe( 380 );

            vi.advanceTimersByTime( 99 );
            expect( cb ).toHaveBeenCalledTimes( 2 );

            vi.advanceTimersByTime( 1 );
            expect( cb ).toHaveBeenCalledTimes( 3 );

            timer.destroy();
        });

        test( 'should invoke onError hook across retry, exhaustion, cap, expiry, postpone, and error-in-handler scenarios', async () =>
        {
            vi.setSystemTime( 2000000000000 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const defaultOnError = vi.fn();
            const taskOnError = vi.fn();
            const timer = new Timer({ onError : defaultOnError });

            // 1. Constructor default onError receives attempt and willRetry
            const failErr = new Error( 'boom' );
            const syncFail = vi.fn(() => { throw failErr });
            timer.set( 't1', 100, syncFail, { retry : { attempts : 1, delay : 50, backoff : 'constant' } });

            vi.advanceTimersByTime( 100 );
            expect( defaultOnError ).toHaveBeenNthCalledWith( 1, failErr, { id : 't1', data : undefined, attempt : 0, willRetry : true });

            vi.advanceTimersByTime( 50 );
            expect( defaultOnError ).toHaveBeenNthCalledWith( 2, failErr, { id : 't1', data : undefined, attempt : 1, willRetry : false });
            expect( timer.size ).toBe( 0 );

            // 2. Per-task onError override & throwing inside onError doesn't break scheduler
            const throwingOnError = vi.fn(() => { throw new Error( 'handler error' ) });
            timer.set( 't2', 100, syncFail, { onError : throwingOnError });
            vi.advanceTimersByTime( 100 );
            expect( throwingOnError ).toHaveBeenCalledWith( failErr, { id : 't2', data : undefined, attempt : 0, willRetry : false });

            // 3. Passing onError: null disables default handler
            defaultOnError.mockClear();
            timer.set( 't3', 100, syncFail, { onError : null });
            vi.advanceTimersByTime( 100 );
            expect( defaultOnError ).not.toHaveBeenCalled();

            // 4. postpone() can update and clear onError
            timer.set( 't4', 100, syncFail, { onError : defaultOnError });
            timer.postpone( 't4', 200, { onError : taskOnError });
            vi.advanceTimersByTime( 200 );
            expect( taskOnError ).toHaveBeenCalledTimes( 1 );
            expect( defaultOnError ).not.toHaveBeenCalled();

            taskOnError.mockClear();
            timer.set( 't5', 100, syncFail, { onError : taskOnError });
            timer.postpone( 't5', 150, { onError : null });
            vi.advanceTimersByTime( 150 );
            expect( taskOnError ).not.toHaveBeenCalled();

            // 5. Capped retry hitting expires calls onError with willRetry: false
            const base = Date.now();
            const capExpireErr = vi.fn();
            timer.set( 'capExp', 100, syncFail,
                {
                    interval : 200,
                    expires  : base + 250,
                    retry    : { attempts : 3, delay : 500, backoff : 'constant' },
                    onError  : capExpireErr
                });
            vi.advanceTimersByTime( 100 );
            expect( capExpireErr ).toHaveBeenCalledWith( failErr, { id : 'capExp', data : undefined, attempt : 0, willRetry : false });
            expect( timer.size ).toBe( 0 );

            // 6. Capped retry NOT hitting expires calls onError with willRetry: false and keeps task
            const capKeepErr = vi.fn();
            timer.set( 'capKeep', 100, syncFail,
                {
                    interval : 200,
                    retry    : { attempts : 3, delay : 500, backoff : 'constant' },
                    onError  : capKeepErr
                });
            vi.advanceTimersByTime( 100 );
            expect( capKeepErr ).toHaveBeenCalledWith( failErr, { id : 'capKeep', data : undefined, attempt : 0, willRetry : false });
            expect( timer.has( 'capKeep' )).toBe( true );
            timer.unset( 'capKeep' );

            // 7. Retry exceeding expires calls onError with willRetry: false
            const retryExpErr = vi.fn();
            timer.set( 'retryExp', 100, syncFail,
                {
                    expires : Date.now() + 150,
                    retry   : { attempts : 2, delay : 200, backoff : 'constant' },
                    onError : retryExpErr
                });
            vi.advanceTimersByTime( 100 );
            expect( retryExpErr ).toHaveBeenCalledWith( failErr, { id : 'retryExp', data : undefined, attempt : 0, willRetry : false });

            // 8. Async rejection forwards error to onError
            const asyncErr = new Error( 'async fail' );
            const asyncOnError = vi.fn();
            timer.set( 'asyncErrTask', 100, () => Promise.reject( asyncErr ), { onError : asyncOnError });
            vi.advanceTimersByTime( 100 );
            await Promise.resolve();
            await Promise.resolve();
            expect( asyncOnError ).toHaveBeenCalledWith( asyncErr, { id : 'asyncErrTask', data : undefined, attempt : 0, willRetry : false });

            timer.destroy();
        });

        test( 'should support unref/ref option and methods, introspection getters, and dynamic global registry reuse', () =>
        {
            vi.setSystemTime( 0 );

            const fakeHandle = { unref : vi.fn(), ref : vi.fn() };
            const setTimeoutSpy = vi.spyOn( globalThis, 'setTimeout' ).mockImplementation(( _fn, _ms ) => fakeHandle as any );
            vi.spyOn( globalThis, 'clearTimeout' ).mockImplementation(() => {});

            const timer = new Timer( 'unref-test', { unref : true });

            expect( timer.size ).toBe( 0 );
            expect( timer.paused ).toBe( false );
            expect( Timer.paused ).toBe( false );
            expect( timer.next( 'missing' )).toBeUndefined();

            // unref/ref before any active timeout return this safely
            expect( timer.ref()).toBe( timer );
            expect( timer.unref()).toBe( timer );

            // Setting a task applies unref to the created timeout
            timer.set( 't1', 500, () => {});
            expect( fakeHandle.unref ).toHaveBeenCalledTimes( 1 );
            expect( timer.size ).toBe( 1 );
            expect( timer.next( 't1' )).toBe( 500 );

            // Explicit ref() and unref() call the active handle methods
            expect( timer.ref()).toBe( timer );
            expect( fakeHandle.ref ).toHaveBeenCalledTimes( 1 );
            expect( timer.unref()).toBe( timer );
            expect( fakeHandle.unref ).toHaveBeenCalledTimes( 2 );

            // Pause/resume state getters
            timer.pause();
            expect( timer.paused ).toBe( true );
            timer.resume();
            expect( timer.paused ).toBe( false );

            Timer.pause();
            expect( Timer.paused ).toBe( true );
            Timer.resume();
            expect( Timer.paused ).toBe( false );

            // Dynamic global registry: reusing timer after destroy() still obeys Timer.pause/resume
            timer.destroy();
            expect( timer.size ).toBe( 0 );
            setTimeoutSpy.mockClear();

            timer.set( 't2', 120000, () => {});
            expect( setTimeoutSpy ).toHaveBeenCalledTimes( 1 );

            // Adding a later task > 60s out after Date.now() moves does NOT re-arm timeout
            vi.setSystemTime( 5000 );
            timer.set( 't3', 130000, () => {});
            expect( setTimeoutSpy ).toHaveBeenCalledTimes( 1 );

            // Adding an overdue task when already scheduled <= now does NOT re-arm timeout
            timer.set( 'overdue1', -100, () => {});
            const afterFirstOverdue = setTimeoutSpy.mock.calls.length;
            timer.set( 'overdue2', -200, () => {});
            expect( setTimeoutSpy ).toHaveBeenCalledTimes( afterFirstOverdue );

            // Global pause still pauses the reused timer
            Timer.pause();
            expect( timer.size ).toBe( 4 );
            Timer.resume();

            timer.destroy();
        });

        test( 'should reject deadline > expires in set() and postpone()', () =>
        {
            const base = 2000000000000;
            vi.setSystemTime( base );

            const timer = new Timer();
            const cb = vi.fn();

            // New task whose deadline exceeds expires must not be scheduled
            timer.set( 'pastExpNew', base + 50, cb, { expires : base + 10 });
            expect( timer.has( 'pastExpNew' )).toBe( false );

            // Existing task updated so deadline > expires must be removed
            timer.set( 'pastExpExisting', base + 10, cb );
            expect( timer.has( 'pastExpExisting' )).toBe( true );
            timer.set( 'pastExpExisting', base + 50, cb, { expires : base + 10 });
            expect( timer.has( 'pastExpExisting' )).toBe( false );

            // postpone() moving deadline past expires must remove task and return false
            timer.set( 'postponeExp', base + 20, cb, { expires : base + 50 });
            expect( timer.postpone( 'postponeExp', base + 80 )).toBe( false );
            expect( timer.has( 'postponeExp' )).toBe( false );

            vi.advanceTimersByTime( 200 );
            expect( cb ).not.toHaveBeenCalled();

            timer.destroy();
        });

        test( 'should defer synchronous <= 0 re-entrant reschedules to the next tick', () =>
        {
            vi.setSystemTime( 0 );

            const timer = new Timer();
            const events: string[] = [];

            timer.set( 'selfResched', 100, () =>
            {
                events.push( 'self-1' );
                timer.set( 'selfResched', 0, () => { events.push( 'self-2' ) });
                timer.set( 'dUnset', 0, () => { events.push( 'unset-should-not-run' ) });
                timer.set( 'dPause', 0, () => { events.push( 'pause-should-not-run' ) });
                timer.set( 'dPostpone', 0, () => { events.push( 'postponed' ) });
                timer.set( 'dKeep', -50, () => { events.push( 'kept' ) });
            });

            // Sibling due task mutates deferred entries during the same dispatch pass
            timer.set( 'sibling', 100, () =>
            {
                events.push( 'sibling' );
                timer.unset( 'dUnset' );
                timer.pause( 'dPause' );
                timer.postpone( 'dPostpone', 50 );
            });

            vi.advanceTimersByTime( 100 );

            // Only the initial two due tasks run in this tick
            expect( events ).toEqual([ 'self-1', 'sibling' ]);

            // Next tick runs deferred tasks ordered by deadline (kept at 50 before self-2 at 100), NOT unset/paused ones
            vi.advanceTimersByTime( 1 );
            expect( events ).toEqual([ 'self-1', 'sibling', 'kept', 'self-2' ]);

            // Postponed task runs at +50ms
            vi.advanceTimersByTime( 50 );
            expect( events ).toEqual([ 'self-1', 'sibling', 'kept', 'self-2', 'postponed' ]);

            timer.destroy();
        });

        test( 'should treat MAX_TIMEOUT_MS as a relative duration matching expires validation', () =>
        {
            const base = 2000000000000;
            const oneYear = 365 * 24 * 60 * 60 * 1000;
            vi.setSystemTime( base );

            const timer = new Timer();
            timer.set( 'year', oneYear, () => {});

            expect( timer.next( 'year' )).toBe( base + oneYear );

            timer.destroy();
        });

        test( 'should validate timezone strictly and allow timezone: null to reset to local time', () =>
        {
            vi.setSystemTime( new Date( '2026-06-20T00:00:00Z' ));

            expect(() => getNextCronDate( '* * * * *', new Date(), '' )).toThrowError( 'Invalid timezone: ' );

            const timer = new Timer({ timezone : 'America/New_York' });
            const cb = vi.fn();

            expect(() => timer.set( 'badTzNonCron', 1000, cb, { timezone : 'Invalid/Zone' })).toThrowError( 'Invalid timezone: Invalid/Zone' );
            expect(() => timer.set( 'emptyTzCron', '* * * * *', cb, { timezone : '' })).toThrowError( 'Invalid timezone: ' );

            // timezone: null overrides constructor default back to local timezone
            timer.set( 'localTz', '0 12 * * *', cb, { timezone : null });
            const expectedLocal = getNextCronDate( '0 12 * * *', new Date()).getTime();
            expect( timer.next( 'localTz' )).toBe( expectedLocal );

            // postpone() validates empty timezone, supports timezone: null, and ignores non-finite offset
            expect(() => timer.postpone( 'localTz', 1000, { timezone : '' })).toThrowError( 'Invalid timezone: ' );
            expect( timer.postpone( 'localTz', 1000, { timezone : null, offset : NaN })).toBe( true );

            timer.destroy();
        });

        test( 'should apply options.offset to cron timers on initial scheduling and rescheduling', () =>
        {
            const timer = new Timer();
            const negCb = vi.fn();
            const posCb = vi.fn();

            // Negative offset: 0 9 * * * with -5000ms fires at 08:59:55 UTC
            vi.setSystemTime( new Date( '2026-06-20T08:59:00Z' ));
            timer.set( 'negCron', '0 9 * * *', negCb, { offset : -5000, timezone : 'UTC' });
            expect( new Date( timer.next( 'negCron' )! ).toISOString()).toBe( '2026-06-20T08:59:55.000Z' );

            vi.advanceTimersByTime( 55000 );
            expect( negCb ).toHaveBeenCalledTimes( 1 );
            expect( new Date( timer.next( 'negCron' )! ).toISOString()).toBe( '2026-06-21T08:59:55.000Z' );

            // Setting after 08:59:55 skips today's offset firing to tomorrow
            vi.setSystemTime( new Date( '2026-06-20T08:59:57Z' ));
            timer.set( 'negCronLate', '0 9 * * *', negCb, { offset : -5000, timezone : 'UTC' });
            expect( new Date( timer.next( 'negCronLate' )! ).toISOString()).toBe( '2026-06-21T08:59:55.000Z' );

            // Positive offset: * * * * * with +5000ms fires at :00:05 and reschedules to :01:05
            vi.setSystemTime( new Date( '2026-06-20T12:00:00Z' ));
            timer.set( 'posCron', '* * * * *', posCb, { offset : 5000, timezone : 'UTC' });
            expect( new Date( timer.next( 'posCron' )! ).toISOString()).toBe( '2026-06-20T12:00:05.000Z' );

            vi.advanceTimersByTime( 5000 );
            expect( posCb ).toHaveBeenCalledTimes( 1 );
            expect( new Date( timer.next( 'posCron' )! ).toISOString()).toBe( '2026-06-20T12:01:05.000Z' );

            timer.destroy();
        });

        test( 'should apply strict Quartz semantics for nW when target day exceeds days in month', () =>
        {
            // 31W skips February (28 days) and fires March 31, 2026 (Tuesday)
            const march = getNextCronDate( '0 12 31W * *', new Date( '2026-02-01T00:00:00Z' ), 'UTC' );
            expect( march.toISOString()).toBe( '2026-03-31T12:00:00.000Z' );

            // 31W skips April (30 days) and fires May 29, 2026 (Friday, since May 31 is Sunday)
            const may = getNextCronDate( '0 12 31W * *', new Date( '2026-04-01T00:00:00Z' ), 'UTC' );
            expect( may.toISOString()).toBe( '2026-05-29T12:00:00.000Z' );

            // 29W in February skips non-leap years and fires leap day Feb 29, 2028 (Tuesday)
            const leap = getNextCronDate( '0 12 29W 2 *', new Date( '2026-01-01T00:00:00Z' ), 'UTC' );
            expect( leap.toISOString()).toBe( '2028-02-29T12:00:00.000Z' );

            // 31W in February never matches
            expect(() => getNextCronDate( '0 12 31W 2 *', new Date( '2026-01-01T00:00:00Z' ), 'UTC' )).toThrowError( 'No matching execution date found within 5 years.' );
        });

        test( 'should pass retry attempt count to TimerCallback and reset on next regular firing', () =>
        {
            vi.setSystemTime( 0 );
            vi.spyOn( Math, 'random' ).mockReturnValue( 0.5 );

            const timer = new Timer();
            const attempts: number[] = [];

            timer.set( 'attemptTask', 100, ({ attempt }) =>
            {
                attempts.push( attempt );

                if( attempts.length <= 2 )
                {
                    throw new Error( 'transient' );
                }
            },
            {
                interval : 1000,
                retry    : { attempts : 3, delay : 50, backoff : 'constant' }
            });

            // Initial run (attempt 0) fails -> retry 1 at 150
            vi.advanceTimersByTime( 100 );
            expect( attempts ).toEqual([ 0 ]);

            // Retry 1 (attempt 1) fails -> retry 2 at 200
            vi.advanceTimersByTime( 50 );
            expect( attempts ).toEqual([ 0, 1 ]);

            // Retry 2 (attempt 2) succeeds -> next regular firing at 200 + 1000 = 1200
            vi.advanceTimersByTime( 50 );
            expect( attempts ).toEqual([ 0, 1, 2 ]);

            // Next regular firing resets attempt back to 0
            vi.advanceTimersByTime( 1000 );
            expect( attempts ).toEqual([ 0, 1, 2, 0 ]);

            timer.destroy();
        });
    });
});


