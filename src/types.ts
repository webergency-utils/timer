export type RetryOptions =
    {
        attempts? : number
        delay?    : number
        backoff?  : 'constant' | 'exponential'
    };

export type TimerErrorContext<Data = any> =
    {
        id        : string
        data      : Data
        attempt   : number
        willRetry : boolean
    };

export type TimerErrorHandler<Data = any> = ( error: unknown, context: TimerErrorContext<Data> ) => void;

export type TimerOptions<Data = any> =
    {
        offset?   : number
        expires?  : Date | number
        data?     : Data
        interval? : number
        retry?    : RetryOptions | null
        timezone? : string | null
        onError?  : TimerErrorHandler<Data> | null
    };

export type TimerConstructorOptions =
    {
        timezone? : string
        retry?    : RetryOptions
        onError?  : TimerErrorHandler
        unref?    : boolean
    };

export type TimerEntry =
    {
        id                 : string
        deadline           : number
        expires?           : number
        offset?            : number
        callback           : TimerCallback
        data               : any
        cron?              : string
        interval?          : number
        retry?             : RetryOptions
        retryAttempt?      : number
        nextRegularFiring? : number
        timezone?          : string
        onError?           : TimerErrorHandler
        paused?            : boolean
        inFlight?          : boolean
        deferredDispatch?  : number
        version?           : number
    };

export type TimerCallback<Data = any> = ( context: { id : string, data : Data, attempt : number }) => any;
