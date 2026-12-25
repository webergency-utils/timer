import RawHeap from '@webergency-utils/heap';
import { getNextCronDate, validateTimeZone } from './cron';
import type { RetryOptions, TimerOptions, TimerConstructorOptions, TimerEntry, TimerCallback, TimerErrorContext, TimerErrorHandler } from './types';

/* v8 ignore next */
const Heap: typeof RawHeap = ( RawHeap as any ).default ?? RawHeap;

export { Timer };
export type { RetryOptions, TimerOptions, TimerConstructorOptions, TimerCallback, TimerErrorContext, TimerErrorHandler };

const MAX_TIMEOUT_MS = 365 * 24 * 60 * 60 * 1000;

const normalize = ( time: Date | number, offset: number = 0 ) =>
{
    const validOffset = ( typeof offset === 'number' && Number.isFinite( offset )) ? offset : 0;

    if( typeof time === 'number' )
    {
        if( !Number.isFinite( time ))
        {
            throw new Error( 'Invalid deadline.' );
        }

        return ( time <= MAX_TIMEOUT_MS ? Date.now() + time : time ) + validOffset;
    }

    if( !time || typeof time !== 'object' )
    {
        throw new Error( 'Invalid deadline.' );
    }

    let ms: number;

    if( typeof time.getTime === 'function' )
    {
        ms = time.getTime();
    }
    else if( typeof time.toISOString === 'function' )
    {
        ms = new Date( time.toISOString()).getTime();
    }
    else
    {
        throw new Error( 'Invalid deadline.' );
    }

    if( !Number.isFinite( ms ))
    {
        throw new Error( 'Invalid deadline.' );
    }

    return ms + validOffset;
};

let globallyPaused = false;

export default class Timer
{
    /* STATIC */

    static #timers = new Set<Timer>();
    static #idCounter = Math.floor( Math.random() * 65536 );

    public static id( prefix: string = '' ): string
    {
        Timer.#idCounter = ( Timer.#idCounter + 1 ) & 0xFFFF;

        return prefix + (( Date.now() % 137438953472 ) * 65536 + Timer.#idCounter );
    }

    public static get paused(): boolean
    {
        return globallyPaused;
    }

    public static pause()
    {
        globallyPaused = true;

        for( const timer of Timer.#timers )
        {
            timer.#schedule();
        }
    }

    public static resume()
    {
        globallyPaused = false;

        for( const timer of Timer.#timers )
        {
            timer.#schedule();
        }
    }

    /* INSTANCE */

    #name : string | undefined;

    public get name()
    {
        return this.#name;
    }

    public get size(): number
    {
        return this.#index.size;
    }

    public get paused(): boolean
    {
        return this.#paused;
    }
    #paused            : boolean = false;
    #unref             : boolean = false;
    #dispatchSeq       : number = 0;
    #activeDispatch    : number = 0;
    #timeout           : ReturnType<typeof setTimeout> | undefined;
    #scheduledDeadline : number | undefined;
    #index = new Map<string, TimerEntry>();
    #heap = new Heap<TimerEntry, string>(( a, b ) => a.deadline - b.deadline, i => i.id );
    #defaultTimezone   : string | undefined;
    #defaultRetry      : RetryOptions | undefined;
    #defaultOnError    : TimerErrorHandler | undefined;

    public constructor( options?: TimerConstructorOptions );
    public constructor( name?: string, options?: TimerConstructorOptions );
    public constructor( nameOrOptions?: string | TimerConstructorOptions, options?: TimerConstructorOptions )
    {
        let name: string | undefined;
        let opts: TimerConstructorOptions | undefined;

        if( typeof nameOrOptions === 'string' )
        {
            name = nameOrOptions;
            opts = options;
        }
        else if( nameOrOptions && typeof nameOrOptions === 'object' )
        {
            opts = nameOrOptions;
        }

        this.#name = name;
        this.#defaultTimezone = opts?.timezone;
        this.#defaultRetry = opts?.retry ? { ...opts.retry } : undefined;
        this.#defaultOnError = opts?.onError;
        this.#unref = Boolean( opts?.unref );

        if( this.#defaultTimezone !== undefined )
        {
            validateTimeZone( this.#defaultTimezone );
        }
    }

    #applyRef( timeout: ReturnType<typeof setTimeout> )
    {
        if( this.#unref && typeof ( timeout as any ).unref === 'function' )
        {
            ( timeout as any ).unref();
        }
    }

    #schedule()
    {
        if( this.#activeDispatch !== 0 )
        {
            return;
        }

        const top = this.#heap.top();

        if( this.#index.size === 0 )
        {
            Timer.#timers.delete( this );
        }

        if( this.#paused || globallyPaused || !top )
        {
            if( this.#timeout )
            {
                clearTimeout( this.#timeout );
                this.#timeout = undefined;
                this.#scheduledDeadline = undefined;
            }

            return;
        }

        const now = Date.now();
        const target = Math.max( now, Math.min( now + 60000, top.deadline ));

        if( this.#timeout && this.#scheduledDeadline !== undefined )
        {
            if( this.#scheduledDeadline === target || ( top.deadline > now + 60000 && this.#scheduledDeadline <= target ) || ( top.deadline <= now && this.#scheduledDeadline <= now ))
            {
                return;
            }
        }

        this.#timeout && clearTimeout( this.#timeout );
        this.#scheduledDeadline = target;
        this.#timeout = setTimeout(() => this.#dispatch(), target - now );
        this.#applyRef( this.#timeout );
    }

    #calcNextRegular( timer: TimerEntry, startTime: number, endTime: number, isAsync: boolean ): number | undefined
    {
        if( timer.cron )
        {
            const offset = timer.offset!;

            try
            {
                return getNextCronDate( timer.cron, new Date( Math.max( endTime, startTime ) - offset ), timer.timezone ).getTime() + offset;
            }
            catch( e )
            {
                return undefined;
            }
        }

        if( timer.interval )
        {
            if( isAsync )
            {
                return endTime + timer.interval;
            }

            return startTime + ( Math.floor( Math.max( 0, endTime - startTime ) / timer.interval ) + 1 ) * timer.interval;
        }

        return undefined;
    }

    #notifyError( timer: TimerEntry, error: unknown, attempt: number, willRetry: boolean )
    {
        if( timer.onError )
        {
            try
            {
                timer.onError( error, { id : timer.id, data : timer.data, attempt, willRetry });
            }
            catch( e )
            {
                // Prevent user error handler from breaking scheduler
            }
        }
    }

    #reschedule( timer: TimerEntry, startTime: number, startVersion: number, endTime: number, isAsync: boolean, failed: boolean, error?: unknown )
    {
        const currentTimer = this.#index.get( timer.id );

        if( currentTimer === timer && currentTimer.version === startVersion )
        {
            const failedAttempt = timer.retryAttempt!;
            timer.inFlight = false;

            if( failed && timer.retry && ( timer.retry.attempts ?? 0 ) > 0 )
            {
                if( !timer.retryAttempt )
                {
                    timer.nextRegularFiring = this.#calcNextRegular( timer, startTime, endTime, isAsync );
                }

                const attempt = timer.retryAttempt! + 1;

                if( attempt <= timer.retry.attempts! )
                {
                    const rawDelay = timer.retry.delay;
                    const baseDelay = ( rawDelay !== undefined && Number.isFinite( rawDelay ) && rawDelay >= 0 ) ? rawDelay : 1000;
                    const multiplier = timer.retry.backoff === 'exponential' ? Math.pow( 2, Math.min( attempt - 1, 30 )) : 1;
                    const retryDelay = Math.min( MAX_TIMEOUT_MS, baseDelay * multiplier );
                    const jitter = retryDelay * ( Math.random() * 0.2 - 0.1 );
                    const retryDeadline = endTime + Math.max( 1, Math.round( retryDelay + jitter ));

                    if( timer.nextRegularFiring !== undefined && retryDeadline >= timer.nextRegularFiring )
                    {
                        if( timer.nextRegularFiring > endTime )
                        {
                            timer.deadline = timer.nextRegularFiring;
                            timer.retryAttempt = 0;
                            timer.nextRegularFiring = undefined;

                            if( timer.expires !== undefined && timer.deadline > timer.expires )
                            {
                                this.#index.delete( timer.id );
                                this.#index.size === 0 && Timer.#timers.delete( this );
                                this.#notifyError( timer, error, failedAttempt, false );

                                return;
                            }

                            !timer.paused && this.#heap.push( timer );
                            isAsync && this.#schedule();
                            this.#notifyError( timer, error, failedAttempt, false );

                            return;
                        }
                    }
                    else
                    {
                        timer.deadline = retryDeadline;
                        timer.retryAttempt = attempt;

                        if( timer.expires !== undefined && timer.deadline > timer.expires )
                        {
                            this.#index.delete( timer.id );
                            this.#index.size === 0 && Timer.#timers.delete( this );
                            this.#notifyError( timer, error, failedAttempt, false );

                            return;
                        }

                        !timer.paused && this.#heap.push( timer );
                        isAsync && this.#schedule();
                        this.#notifyError( timer, error, failedAttempt, true );

                        return;
                    }
                }
            }

            timer.retryAttempt = 0;
            timer.nextRegularFiring = undefined;

            const nextDeadline = this.#calcNextRegular( timer, startTime, endTime, isAsync );

            if( nextDeadline === undefined || ( timer.expires !== undefined && nextDeadline > timer.expires ))
            {
                this.#index.delete( timer.id );
                this.#index.size === 0 && Timer.#timers.delete( this );
                failed && this.#notifyError( timer, error, failedAttempt, false );

                return;
            }

            timer.deadline = nextDeadline;
            !timer.paused && this.#heap.push( timer );
            isAsync && this.#schedule();
            failed && this.#notifyError( timer, error, failedAttempt, false );
        }
    }

    #dispatch()
    {
        this.#timeout = undefined;
        this.#scheduledDeadline = undefined;

        const dispatchId = ++this.#dispatchSeq;
        this.#activeDispatch = dispatchId;

        let top;
        const now = Date.now();
        const deferred: TimerEntry[] = [];

        while( !( this.#paused || globallyPaused ) && ( top = this.#heap.top()) && ( top.deadline <= now ))
        {
            const timer = this.#heap.pop()!;

            if( timer.deferredDispatch === dispatchId )
            {
                deferred.push( timer );

                continue;
            }

            const startTime = timer.deadline;
            const startVersion = timer.version!;

            if( timer.expires !== undefined && timer.expires < now - 100 )
            {
                this.#index.delete( timer.id );

                continue;
            }

            timer.inFlight = true;

            let result: any = null;
            let threwSync = false;
            let syncError: unknown;

            try
            {
                result = timer.callback({ id : timer.id, data : timer.data, attempt : timer.retryAttempt! });
            }
            catch( e )
            {
                threwSync = true;
                syncError = e;
            }

            if( !threwSync && result && typeof ( result as any ).then === 'function' )
            {
                ( result as any ).then(
                    () => this.#reschedule( timer, startTime, startVersion, Date.now(), true, false ),
                    ( err: unknown ) => this.#reschedule( timer, startTime, startVersion, Date.now(), true, true, err )
                );
            }
            else
            {
                this.#reschedule( timer, startTime, startVersion, Date.now(), false, threwSync, syncError );
            }
        }

        for( const entry of deferred )
        {
            if( this.#index.get( entry.id ) === entry && !entry.paused && !this.#heap.has( entry.id ))
            {
                this.#heap.push( entry );
            }
        }

        this.#activeDispatch = 0;
        this.#schedule();
    }

    public id( prefix: string = '' ): string
    {
        return Timer.id( prefix );
    }

    public has( id: string ): boolean
    {
        return this.#index.has( id );
    }

    public next( id: string ): number | undefined
    {
        return this.#index.get( id )?.deadline;
    }

    public ids(): string[]
    {
        return Array.from( this.#index.keys());
    }

    public set<Data = any>( id: string, deadline: Date | number | string, callback: TimerCallback<Data>, options: TimerOptions<Data> = {})
    {
        if( typeof callback !== 'function' )
        {
            throw new TypeError( 'Callback must be a function.' );
        }

        if( typeof deadline === 'string' && options.interval !== undefined )
        {
            throw new Error( 'Cron timers cannot have an interval option.' );
        }

        if( options.expires !== undefined )
        {
            if( typeof options.expires === 'number' && ( !Number.isFinite( options.expires ) || options.expires <= MAX_TIMEOUT_MS ))
            {
                throw new Error( 'Expiry time must be an absolute timestamp or Date.' );
            }
        }

        if( options.timezone !== undefined && options.timezone !== null )
        {
            validateTimeZone( options.timezone );
        }

        let timer = this.#index.get( id );
        const expires = options.expires !== undefined ? normalize( options.expires ) : undefined;
        const offset = ( typeof options.offset === 'number' && Number.isFinite( options.offset )) ? options.offset : 0;
        const timezone = options.timezone !== undefined
            ? ( options.timezone ?? undefined )
            : this.#defaultTimezone;
        const interval = ( typeof options.interval === 'number' && Number.isFinite( options.interval ) && options.interval > 0 ) ? options.interval : undefined;
        const retry = options.retry !== undefined
            ? ( options.retry ? { ...options.retry } : undefined )
            : ( this.#defaultRetry ? { ...this.#defaultRetry } : undefined );
        const onError = options.onError !== undefined
            ? ( options.onError ?? undefined )
            : this.#defaultOnError;

        let actualDeadline: number;
        let cronExpr: string | undefined;

        if( typeof deadline === 'string' )
        {
            cronExpr = deadline;
            actualDeadline = getNextCronDate( deadline, new Date( Date.now() - offset ), timezone ).getTime() + offset;
        }
        else
        {
            actualDeadline = normalize( deadline, offset );
        }

        if( expires !== undefined && ( expires < Date.now() || actualDeadline > expires ))
        {
            if( timer )
            {
                this.unset( id );
            }

            return;
        }

        if( timer )
        {
            timer.version = timer.version! + 1;
            timer.inFlight = false;
            timer.deferredDispatch = this.#activeDispatch;
            timer.deadline = actualDeadline;
            timer.expires = expires;
            timer.offset = offset;
            timer.callback = callback;
            timer.data = options.data;
            timer.cron = cronExpr;
            timer.interval = interval;
            timer.retry = retry;
            timer.retryAttempt = 0;
            timer.nextRegularFiring = undefined;
            timer.timezone = timezone;
            timer.onError = onError;

            if( timer.paused || !this.#heap.has( id ))
            {
                timer.paused = false;
                this.#heap.push( timer );
            }
            else
            {
                this.#heap.update( timer );
            }
        }
        else
        {
            this.#index.set( id, timer = { id, deadline : actualDeadline, expires, offset, callback, data : options.data, cron : cronExpr, interval, retry, retryAttempt : 0, nextRegularFiring : undefined, timezone, onError, inFlight : false, deferredDispatch : this.#activeDispatch, version : 1 });
            this.#heap.push( timer );
        }

        Timer.#timers.add( this );
        this.#schedule();
    }

    public postpone( id: string, deadline: Date | number, options: Omit<TimerOptions, 'data' | 'interval'> = {}): boolean
    {
        const timer = this.#index.get( id );

        if( !timer ){ return false }

        if( options.expires !== undefined )
        {
            if( typeof options.expires === 'number' && ( !Number.isFinite( options.expires ) || options.expires <= MAX_TIMEOUT_MS ))
            {
                throw new Error( 'Expiry time must be an absolute timestamp or Date.' );
            }
        }

        if( options.timezone !== undefined && options.timezone !== null )
        {
            validateTimeZone( options.timezone );
        }

        const newDeadline = normalize( deadline, options.offset );
        const expires = options.expires !== undefined ? normalize( options.expires ) : timer.expires;

        if( expires !== undefined && ( expires < Date.now() || newDeadline > expires ))
        {
            this.unset( id );

            return false;
        }

        timer.version = timer.version! + 1;
        timer.inFlight = false;
        timer.deferredDispatch = this.#activeDispatch;
        timer.deadline = newDeadline;
        timer.expires = expires;
        timer.retryAttempt = 0;
        timer.nextRegularFiring = undefined;

        if( options.timezone !== undefined )
        {
            timer.timezone = options.timezone ?? undefined;
        }

        if( options.retry !== undefined )
        {
            timer.retry = options.retry ? { ...options.retry } : undefined;
        }

        if( options.onError !== undefined )
        {
            timer.onError = options.onError ?? undefined;
        }

        if( !timer.paused )
        {
            if( !this.#heap.has( timer.id ))
            {
                this.#heap.push( timer );
            }
            else
            {
                this.#heap.update( timer );
            }
        }

        this.#schedule();

        return true;
    }

    public unset( id: string ): boolean
    {
        const timer = this.#index.get( id );

        if( timer )
        {
            this.#index.delete( id );
            this.#heap.delete( timer );
            this.#index.size === 0 && Timer.#timers.delete( this );

            this.#schedule();
        }

        return !!timer;
    }

    public clear()
    {
        this.#index.clear();
        this.#heap.clear();
        Timer.#timers.delete( this );

        this.#schedule();
    }

    public unref(): this
    {
        this.#unref = true;

        if( this.#timeout && typeof ( this.#timeout as any ).unref === 'function' )
        {
            ( this.#timeout as any ).unref();
        }

        return this;
    }

    public ref(): this
    {
        this.#unref = false;

        if( this.#timeout && typeof ( this.#timeout as any ).ref === 'function' )
        {
            ( this.#timeout as any ).ref();
        }

        return this;
    }

    public pause(): void;
    public pause( id: string ): boolean;
    public pause( id?: string ): boolean | void;
    public pause( id?: string ): boolean | void
    {
        if( id === undefined )
        {
            this.#paused = true;
            this.#schedule();

            return;
        }

        const timer = this.#index.get( id );

        if( timer && !timer.paused )
        {
            timer.paused = true;
            this.#heap.delete( timer );
            this.#schedule();

            return true;
        }

        return false;
    }

    public resume(): void;
    public resume( id: string ): boolean;
    public resume( id?: string ): boolean | void;
    public resume( id?: string ): boolean | void
    {
        if( id === undefined )
        {
            this.#paused = false;
            this.#schedule();

            return;
        }

        const timer = this.#index.get( id );

        if( timer && timer.paused )
        {
            timer.paused = false;

            if( !timer.inFlight )
            {
                this.#heap.push( timer );
                this.#schedule();
            }

            return true;
        }

        return false;
    }

    public destroy()
    {
        this.clear();
    }
}
