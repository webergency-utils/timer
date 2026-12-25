const { FuzzedDataProvider } = require('@jazzer.js/core');
const Timer = require('./dist/timer.cjs');

const CRON_PATTERNS = [
  '* * * * *',
  '*/5 * * * *',
  '0 0 * * *',
  '0 1 * * *',
  '0 2 * * *',
  '45 1 * * *',
  '30 14 1 1 *',
  '0 12 * * 1-5',
  '7 17 27 * 1-7',
  '0 12 L * *',
  '0 12 LW * *',
  '0 12 15W * *',
  '0 12 31W * *',
  '0 12 29W 2 *',
  '0 12 * * 5L',
  '0 12 * * 5#3',
  '0 12 * * sun-sun',
  '0 12 * janfeb *',
  '0 12 * * sunmon',
  'invalid cron pattern'
];

const TIMEZONES = [
  'UTC',
  'Europe/Prague',
  'Europe/London',
  'America/New_York',
  'America/Havana',
  'America/Santiago',
  'Atlantic/Azores',
  'Australia/Lord_Howe',
  'Asia/Tokyo',
  '',
  null,
  undefined,
  'Invalid/Timezone'
];

function pickOnError(provider) {
  const mode = provider.consumeIntegralInRange(0, 3);
  if (mode === 0) return undefined;
  if (mode === 1) return null;
  if (mode === 2) return () => {};
  return () => { throw new Error('fuzz onError'); };
}

function pickExpires(provider) {
  const mode = provider.consumeIntegralInRange(0, 3);
  if (mode === 0) return undefined;
  if (mode === 1) return Date.now() - provider.consumeIntegralInRange(1, 5000);
  if (mode === 2) return Date.now() + provider.consumeIntegralInRange(1, 50);
  return Date.now() + provider.consumeIntegralInRange(1000, 120000);
}

module.exports.fuzz = function(data) {
  let timer;
  try {
    const provider = new FuzzedDataProvider(data);

    const tz = provider.pickValue(TIMEZONES);
    const hasRetry = provider.consumeBoolean();
    const retry = hasRetry
      ? {
          attempts: provider.consumeIntegralInRange(1, 5),
          delay: provider.consumeIntegralInRange(10, 1000),
          backoff: provider.consumeBoolean() ? 'exponential' : 'constant'
        }
      : undefined;
    const ctorOnError = provider.consumeBoolean() ? undefined : pickOnError(provider);
    const ctorOpts = {
      retry,
      unref: provider.consumeBoolean()
    };
    if (tz !== null && tz !== undefined) {
      ctorOpts.timezone = tz;
    }
    if (ctorOnError) {
      ctorOpts.onError = ctorOnError;
    }

    try {
      timer = new Timer('fuzz-timer', ctorOpts);
    } catch (e) {
      if (tz === 'Invalid/Timezone' || tz === '') {
        return;
      }
      throw e;
    }

    const numOperations = provider.consumeIntegralInRange(1, 25);

    for (let i = 0; i < numOperations; i++) {
      const op = provider.consumeIntegralInRange(0, 16);
      const taskId = 'task_' + provider.consumeIntegralInRange(0, 10);

      switch (op) {
        case 0: {
          // set with timestamp/number
          const delay = provider.consumeIntegralInRange(-100, 100000);
          const interval = provider.consumeBoolean() ? provider.consumeIntegralInRange(0, 5000) : undefined;
          const offset = provider.consumeBoolean() ? provider.consumeIntegralInRange(-5000, 5000) : undefined;
          const expires = pickExpires(provider);
          const timezone = provider.pickValue(TIMEZONES);
          const onError = pickOnError(provider);
          try {
            timer.set(taskId, delay, () => {}, { interval, offset, expires, timezone, onError, data: provider.consumeString(10) });
          } catch (e) {
            if (e instanceof TypeError) { throw e; }
          }
          break;
        }
        case 1: {
          // set with cron string
          const cronExpr = provider.consumeBoolean() ? provider.pickValue(CRON_PATTERNS) : provider.consumeString(25);
          const offset = provider.consumeBoolean() ? provider.consumeIntegralInRange(-10000, 10000) : undefined;
          const expires = pickExpires(provider);
          const timezone = provider.pickValue(TIMEZONES);
          const onError = pickOnError(provider);
          try {
            timer.set(taskId, cronExpr, () => {}, { offset, expires, timezone, onError, data: provider.consumeString(10) });
          } catch (e) {
            if (e instanceof TypeError) { throw e; }
          }
          break;
        }
        case 2: {
          // set with Date
          const futureDate = new Date(Date.now() + provider.consumeIntegralInRange(-1000, 60000));
          const offset = provider.consumeBoolean() ? provider.consumeIntegralInRange(-5000, 5000) : undefined;
          const expires = pickExpires(provider);
          const timezone = provider.pickValue(TIMEZONES);
          const onError = pickOnError(provider);
          try {
            timer.set(taskId, futureDate, () => {}, { offset, expires, timezone, onError });
          } catch (e) {
            if (e instanceof TypeError) { throw e; }
          }
          break;
        }
        case 3: {
          const delay = provider.consumeIntegralInRange(-100, 5000);
          const offset = provider.consumeBoolean() ? provider.consumeIntegralInRange(-5000, 5000) : undefined;
          const expires = pickExpires(provider);
          const timezone = provider.pickValue(TIMEZONES);
          const onError = pickOnError(provider);
          const retryOpt = provider.consumeBoolean()
            ? (provider.consumeBoolean() ? null : { attempts: provider.consumeIntegralInRange(0, 3), delay: provider.consumeIntegralInRange(1, 500) })
            : undefined;
          try {
            timer.postpone(taskId, delay, { offset, expires, timezone, onError, retry: retryOpt });
          } catch (e) {
            if (e instanceof TypeError) { throw e; }
          }
          break;
        }
        case 4:
          timer.pause(provider.consumeBoolean() ? taskId : undefined);
          break;
        case 5:
          timer.resume(provider.consumeBoolean() ? taskId : undefined);
          break;
        case 6:
          timer.unset(taskId);
          break;
        case 7:
          timer.has(taskId);
          break;
        case 8:
          timer.ids();
          break;
        case 9:
          timer.id('prefix_');
          Timer.id('static_');
          break;
        case 10:
          if (provider.consumeBoolean()) {
            Timer.pause();
          } else {
            Timer.resume();
          }
          break;
        case 11:
          timer.clear();
          break;
        case 12:
          timer.unref();
          break;
        case 13:
          timer.ref();
          break;
        case 14:
          timer.next(taskId);
          break;
        case 15:
          void timer.size;
          break;
        case 16:
          void timer.paused;
          void Timer.paused;
          break;
      }
    }
  } finally {
    if (timer) {
      try {
        timer.destroy();
      } catch (e) {
        // ignore cleanup error
      }
    }
    try {
      Timer.resume();
    } catch (e) {
      // ignore cleanup error
    }
  }
};
