/** D1 bindings that intercept statements for races, recording, and faults. */
import {env} from 'cloudflare:workers';

/**
 * Bindings whose D1 wraps every statement execution and batch through `onCall`.
 * `onCall` is invoked synchronously before the wrapped call yields so callers
 * can track in-flight overlap before the first microtask.
 */
export function interceptD1(
  onCall: <T>(queries: string[], run: () => Promise<T>) => Promise<T>
): Cloudflare.Env {
  // D1's batch() needs the native statements back, and their query text.
  const natives = new WeakMap<
    object,
    {statement: D1PreparedStatement; query: string}
  >();
  const wrap = (
    statement: D1PreparedStatement,
    query: string
  ): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (property === 'bind') {
          return (...args: unknown[]) => wrap(target.bind(...args), query);
        }
        if (['run', 'all', 'raw', 'first'].includes(String(property))) {
          return (...args: unknown[]) =>
            onCall([query], () =>
              Promise.resolve(
                (value as (...a: unknown[]) => unknown).apply(target, args)
              )
            );
        }
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    natives.set(proxy, {statement, query});
    return proxy;
  };
  const database = new Proxy(env.DB, {
    get(target, property) {
      if (property === 'prepare') {
        return (query: string) => wrap(target.prepare(query), query);
      }
      if (property === 'batch') {
        return (statements: D1PreparedStatement[]) => {
          const unwrapped = statements.map(
            statement => natives.get(statement) ?? {statement, query: ''}
          );
          return onCall(
            unwrapped.map(({query}) => query),
            () => target.batch(unwrapped.map(({statement}) => statement))
          );
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(env, {
    get: (target, property) =>
      property === 'DB' ? database : Reflect.get(target, property),
  });
}

/**
 * Bindings whose D1 runs `competitor` immediately before the first statement
 * inserting into `table` executes: the narrowest race window left once a
 * create computes its rank inside the INSERT itself.
 */
export function raceBeforeInsert(
  table: string,
  competitor: () => Promise<unknown>
): Cloudflare.Env {
  return raceBeforeStatement(
    new RegExp(`^\\s*insert into "${table}"`, 'i'),
    competitor
  );
}

/**
 * Bindings whose D1 runs `competitor` immediately before the first statement
 * matching `pattern` executes.
 */
export function raceBeforeStatement(
  pattern: RegExp,
  competitor: () => Promise<unknown>
): Cloudflare.Env {
  let fired = false;
  return interceptD1(async (queries, run) => {
    if (!fired && queries.some(query => pattern.test(query))) {
      fired = true;
      await competitor();
    }
    return run();
  });
}
