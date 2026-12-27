// Main-thread concurrency primitives, cancellable tick scheduler, daemon worker pool,
// Netty-safe PacketInbox, finite-timeout HTTP client, and main-thread-dispatching Promise.

import {
    AtomicInteger,
    BufferedReader,
    ConcurrentLinkedQueue,
    Executors,
    GZIPInputStream,
    InputStreamReader,
    JavaURL,
    OutputStreamWriter,
    getMinecraft
} from './Compat';

let unloaded = false;

// Thread-safe main-thread task queue drained every Minecraft tick (zero dependency on Client.scheduleTask(0))
const mainQueue = new ConcurrentLinkedQueue();
const mainQueueTrigger = register('tick', () => {
    if (unloaded) return;
    let task;
    let budget = 256;
    while (budget-- > 0 && (task = mainQueue.poll()) !== null) {
        if (unloaded) break;
        try {
            task();
        } catch (error) {
            console.error('[V6 MainTask Error]: ' + error + (error?.stack ? '\n' + error.stack : ''));
        }
    }
});

export function isMainThread() {
    try {
        const mc = getMinecraft();
        if (mc && typeof mc.isSameThread === 'function') return !!mc.isSameThread();
    } catch (error) {}
    return false;
}

export function scheduleMain(task, delayTicks) {
    if (unloaded || typeof task !== 'function') return;
    const ticks = Number.isFinite(delayTicks) && delayTicks > 0 ? Math.floor(delayTicks) : 0;
    if (ticks <= 0) {
        mainQueue.offer(task);
        return;
    }
    mainQueue.offer(() => {
        if (unloaded) return;
        scheduleTicks(ticks, task, { scope: 'session' });
    });
}

export function runOnMain(task) {
    if (unloaded || typeof task !== 'function') return;
    if (isMainThread()) {
        try {
            task();
        } catch (error) {
            console.error('[V6 MainTask Error]: ' + error + (error?.stack ? '\n' + error.stack : ''));
        }
        return;
    }
    scheduleMain(task, 0);
}

// Daemon worker pool shut down automatically on gameUnload
const workerCounter = new AtomicInteger(1);
const workerPool = Executors.newCachedThreadPool((runnable) => {
    const thread = new java.lang.Thread(runnable);
    thread.setDaemon(true);
    thread.setName('V6-Worker-' + workerCounter.getAndIncrement());
    return thread;
});

export function executeAsync(task, onError) {
    if (unloaded || workerPool.isShutdown() || typeof task !== 'function') return false;
    workerPool.execute(() => {
        if (unloaded) return;
        try {
            task();
        } catch (error) {
            if (typeof onError === 'function') {
                scheduleMain(() => onError(error), 0);
            } else {
                console.error('[V6 Worker Error]: ' + error + (error?.stack ? '\n' + error.stack : ''));
            }
        }
    });
    return true;
}

// Cancellable main-thread tick scheduler with worldUnload/owner cleanup
let currentTick = 0;
let nextTaskId = 1;
let scheduledTasks = [];
let schedulerTickTrigger = null;

function syncSchedulerTrigger() {
    if (!schedulerTickTrigger) return;
    if (scheduledTasks.length > 0 && !schedulerTickTrigger.isRegistered()) schedulerTickTrigger.register();
    else if (scheduledTasks.length === 0 && schedulerTickTrigger.isRegistered()) schedulerTickTrigger.unregister();
}

schedulerTickTrigger = register('tick', () => {
    currentTick++;
    if (scheduledTasks.length === 0) {
        syncSchedulerTrigger();
        return;
    }

    const due = [];
    const remaining = [];
    for (let i = 0; i < scheduledTasks.length; i++) {
        const entry = scheduledTasks[i];
        if (!entry || entry.cancelled) continue;
        if (entry.runAtTick <= currentTick) due.push(entry);
        else remaining.push(entry);
    }
    scheduledTasks = remaining;

    for (let i = 0; i < due.length; i++) {
        const entry = due[i];
        if (entry.cancelled) continue;
        entry.done = true;
        try {
            entry.fn();
        } catch (error) {
            console.error('[V6 Scheduler Error]: ' + error + (error?.stack ? '\n' + error.stack : ''));
        }
    }

    syncSchedulerTrigger();
}).unregister();

export function scheduleTicks(delayTicks, fn, options) {
    if (unloaded || typeof fn !== 'function') {
        return {
            id: 0,
            cancel() {},
            isPending() {
                return false;
            },
            isDone() {
                return false;
            },
        };
    }

    const opts = options || {};
    const scope = opts.scope === 'session' ? 'session' : 'world';
    const owner = opts.owner || null;
    const ticks = Number.isFinite(delayTicks) ? Math.max(1, Math.floor(delayTicks)) : 1;

    const entry = {
        id: nextTaskId++,
        runAtTick: 0,
        fn,
        scope,
        owner,
        cancelled: false,
        done: false,
    };

    const enqueue = () => {
        if (unloaded || entry.cancelled) return;
        entry.runAtTick = currentTick + ticks;
        scheduledTasks.push(entry);
        syncSchedulerTrigger();
    };

    runOnMain(enqueue);

    return {
        id: entry.id,
        cancel() {
            entry.cancelled = true;
        },
        isPending() {
            return !entry.cancelled && !entry.done;
        },
        isDone() {
            return entry.done;
        },
    };
}

export function cancelTasksByOwner(owner) {
    if (!owner) return;
    runOnMain(() => {
        for (let i = 0; i < scheduledTasks.length; i++) {
            if (scheduledTasks[i].owner === owner) scheduledTasks[i].cancelled = true;
        }
        scheduledTasks = scheduledTasks.filter((entry) => !entry.cancelled);
        syncSchedulerTrigger();
    });
}

function cancelWorldScopedTasks() {
    for (let i = 0; i < scheduledTasks.length; i++) {
        if (scheduledTasks[i].scope === 'world') scheduledTasks[i].cancelled = true;
    }
    scheduledTasks = scheduledTasks.filter((entry) => !entry.cancelled);
    syncSchedulerTrigger();
}

// PacketInbox: Netty thread extracts immutable primitives into a thread-safe queue;
// main tick thread drains and invokes handler safely.
const activeInboxes = new Set();

export function createPacketInbox(packetClass, extractor, handler, options) {
    const opts = options || {};
    const maxQueued = Number.isFinite(opts.maxQueued) && opts.maxQueued > 0 ? Math.floor(opts.maxQueued) : 256;
    const clearOnUnload = opts.clearOnWorldUnload !== false;
    const queue = new ConcurrentLinkedQueue();
    const queuedCount = new AtomicInteger(0);
    let active = false;

    const packetTrigger = register('packetReceived', (packet) => {
        if (!active || unloaded) return;
        try {
            const payload = extractor(packet);
            if (payload === null || payload === undefined) return;
            if (queuedCount.get() >= maxQueued && queue.poll() !== null) {
                queuedCount.decrementAndGet();
            }
            queue.offer(payload);
            queuedCount.incrementAndGet();
        } catch (error) {
            console.error('[V6 PacketInbox Extract Error]: ' + error);
        }
    }).unregister();

    if (Array.isArray(packetClass)) {
        packetTrigger.setFilteredClasses(packetClass);
    } else if (packetClass) {
        packetTrigger.setFilteredClass(packetClass);
    }

    const tickTrigger = register('tick', () => {
        if (!active || unloaded) return;
        let item;
        let budget = maxQueued;
        while (budget-- > 0 && (item = queue.poll()) !== null) {
            queuedCount.decrementAndGet();
            if (!active || unloaded) break;
            try {
                handler(item);
            } catch (error) {
                console.error('[V6 PacketInbox Handler Error]: ' + error + (error?.stack ? '\n' + error.stack : ''));
            }
        }
    }).unregister();

    const inbox = {
        start() {
            if (active || unloaded) return;
            active = true;
            queue.clear();
            queuedCount.set(0);
            activeInboxes.add(inbox);
            packetTrigger.register();
            tickTrigger.register();
        },
        stop() {
            if (!active) return;
            active = false;
            packetTrigger.unregister();
            tickTrigger.unregister();
            queue.clear();
            queuedCount.set(0);
            activeInboxes.delete(inbox);
        },
        clear() {
            queue.clear();
            queuedCount.set(0);
        },
        isActive() {
            return active;
        },
        _clearOnWorldUnload() {
            if (clearOnUnload) {
                queue.clear();
                queuedCount.set(0);
            }
        },
    };

    return inbox;
}

// Main-thread-dispatching Promise (never dispatches on setTimeout worker threads)
const PENDING = 0;
const FULFILLED = 1;
const REJECTED = 2;

function resolvePromise(promise, value, fulfill, reject) {
    if (value === promise) {
        reject(new TypeError('Promise cannot resolve with itself'));
        return;
    }
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) {
        fulfill(value);
        return;
    }

    let then;
    try {
        then = value.then;
    } catch (error) {
        reject(error);
        return;
    }

    if (typeof then !== 'function') {
        fulfill(value);
        return;
    }

    let called = false;
    try {
        then.call(
            value,
            (result) => {
                if (called) return;
                called = true;
                resolvePromise(promise, result, fulfill, reject);
            },
            (error) => {
                if (called) return;
                called = true;
                reject(error);
            }
        );
    } catch (error) {
        if (!called) reject(error);
    }
}

export class V6Promise {
    constructor(executor) {
        this._state = PENDING;
        this._value = undefined;
        this._handlers = [];

        const settleOnMain = (targetState, value) => {
            if (this._state !== PENDING) return;
            this._value = value;
            this._state = targetState;
            this._scheduleFlush();
        };

        const fulfill = (value) => {
            if (!isMainThread()) {
                scheduleMain(() => fulfill(value), 0);
                return;
            }
            resolvePromise(
                this,
                value,
                (v) => settleOnMain(FULFILLED, v),
                (r) => settleOnMain(REJECTED, r)
            );
        };
        const reject = (reason) => {
            if (!isMainThread()) {
                scheduleMain(() => reject(reason), 0);
                return;
            }
            settleOnMain(REJECTED, reason);
        };

        try {
            executor(fulfill, reject);
        } catch (error) {
            reject(error);
        }
    }

    _scheduleFlush() {
        scheduleMain(() => {
            if (this._state === PENDING) return;
            const list = this._handlers;
            this._handlers = [];
            for (let i = 0; i < list.length; i++) {
                this._invokeHandler(list[i]);
            }
        }, 0);
    }

    _invokeHandler(record) {
        const isFulfilled = this._state === FULFILLED;
        const cb = isFulfilled ? record.onFulfilled : record.onRejected;
        if (typeof cb !== 'function') {
            if (isFulfilled) record.resolve(this._value);
            else record.reject(this._value);
            return;
        }
        try {
            const out = cb(this._value);
            record.resolve(out);
        } catch (error) {
            record.reject(error);
        }
    }

    then(onFulfilled, onRejected) {
        return new V6Promise((resolve, reject) => {
            const record = { onFulfilled, onRejected, resolve, reject };
            if (this._state === PENDING) {
                this._handlers.push(record);
            } else {
                scheduleMain(() => this._invokeHandler(record), 0);
            }
        });
    }

    catch(onRejected) {
        return this.then(null, onRejected);
    }

    finally(onFinally) {
        if (typeof onFinally !== 'function') return this.then(onFinally, onFinally);
        return this.then(
            (value) => V6Promise.resolve(onFinally()).then(() => value),
            (reason) =>
                V6Promise.resolve(onFinally()).then(() => {
                    throw reason;
                })
        );
    }

    static resolve(value) {
        if (value instanceof V6Promise) return value;
        return new V6Promise((resolve) => resolve(value));
    }

    static reject(reason) {
        return new V6Promise((_resolve, reject) => reject(reason));
    }

    static all(promises) {
        return new V6Promise((resolve, reject) => {
            if (!promises || promises.length === 0) {
                resolve([]);
                return;
            }
            const results = new Array(promises.length);
            let remaining = promises.length;
            promises.forEach((p, idx) => {
                V6Promise.resolve(p).then((val) => {
                    results[idx] = val;
                    remaining--;
                    if (remaining === 0) resolve(results);
                }, reject);
            });
        });
    }

    static race(promises) {
        return new V6Promise((resolve, reject) => {
            if (!promises) return;
            promises.forEach((p) => {
                V6Promise.resolve(p).then(resolve, reject);
            });
        });
    }

    static allSettled(promises) {
        return new V6Promise((resolve) => {
            if (!promises || promises.length === 0) {
                resolve([]);
                return;
            }
            const results = new Array(promises.length);
            let remaining = promises.length;
            promises.forEach((p, idx) => {
                V6Promise.resolve(p).then(
                    (value) => {
                        results[idx] = { status: 'fulfilled', value };
                        remaining--;
                        if (remaining === 0) resolve(results);
                    },
                    (reason) => {
                        results[idx] = { status: 'rejected', reason };
                        remaining--;
                        if (remaining === 0) resolve(results);
                    }
                );
            });
        });
    }
}

export { V6Promise as Promise };

// Finite-timeout HTTP client executed on daemon pool, resolving on main thread
const DEFAULT_HTTP_TIMEOUT_MS = 15000;

export function httpRequest(rawOptions) {
    const options = typeof rawOptions === 'string' ? { url: rawOptions } : rawOptions || {};
    const connectTimeout = Number.isFinite(options.connectTimeout)
        ? Math.max(100, options.connectTimeout)
        : Number.isFinite(options.timeout)
          ? Math.max(100, options.timeout)
          : DEFAULT_HTTP_TIMEOUT_MS;
    const readTimeout = Number.isFinite(options.readTimeout)
        ? Math.max(100, options.readTimeout)
        : Number.isFinite(options.timeout)
          ? Math.max(100, options.timeout)
          : DEFAULT_HTTP_TIMEOUT_MS;

    return new V6Promise((resolve, reject) => {
        const submitted = executeAsync(() => {
            let connection = null;
            let writer = null;
            let reader = null;
            try {
                connection = new JavaURL(options.url).openConnection();
                connection.setRequestMethod((options.method || 'GET').toUpperCase());
                connection.setConnectTimeout(connectTimeout);
                connection.setReadTimeout(readTimeout);
                connection.setInstanceFollowRedirects(options.followRedirect !== false);
                connection.setRequestProperty('Accept-Encoding', 'gzip');
                connection.setRequestProperty('User-Agent', 'Mozilla/5.0 (compatible; V6/1.0)');

                const reqHeaders = options.headers || {};
                Object.keys(reqHeaders).forEach((name) => {
                    connection.setRequestProperty(name, String(reqHeaders[name]));
                });

                if (options.body !== undefined) {
                    connection.setDoOutput(true);
                    if (!reqHeaders['Content-Type']) {
                        connection.setRequestProperty('Content-Type', 'application/json; charset=UTF-8');
                    }
                    writer = new OutputStreamWriter(connection.getOutputStream(), 'UTF-8');
                    writer.write(typeof options.body === 'object' ? JSON.stringify(options.body) : String(options.body));
                    writer.flush();
                    writer.close();
                    writer = null;
                }

                const statusCode = Number(connection.getResponseCode());
                let stream = statusCode > 299 ? connection.getErrorStream() : connection.getInputStream();
                let body = '';

                if (stream !== null) {
                    const encoding = String(connection.getContentEncoding() || '').toLowerCase();
                    if (encoding === 'gzip') stream = new GZIPInputStream(stream);
                    reader = new BufferedReader(new InputStreamReader(stream, 'UTF-8'));
                    const sb = new java.lang.StringBuilder(65536);
                    let line;
                    while ((line = reader.readLine()) !== null) {
                        sb.append(line);
                    }
                    body = String(sb.toString());
                    reader.close();
                    reader = null;
                }

                if (options.json && body.length > 0) body = JSON.parse(body);

                if (statusCode > 299) {
                    reject({ statusCode, body });
                    return;
                }

                if (!options.resolveWithFullResponse) {
                    resolve(body);
                    return;
                }

                const headers = {};
                const headerFields = connection.getHeaderFields();
                if (headerFields) {
                    const keyIter = headerFields.keySet().iterator();
                    while (keyIter.hasNext()) {
                        const key = keyIter.next();
                        if (key !== null) {
                            const vals = headerFields.get(key);
                            if (vals && vals.size() > 0) headers[String(key)] = String(vals.get(0));
                        }
                    }
                }

                resolve({
                    statusCode,
                    statusMessage: String(connection.getResponseMessage() || ''),
                    headers,
                    body,
                });
            } catch (error) {
                reject(error);
            } finally {
                try {
                    if (writer) writer.close();
                } catch (e) {}
                try {
                    if (reader) reader.close();
                } catch (e) {}
                try {
                    if (connection) connection.disconnect();
                } catch (e) {}
            }
        });

        if (!submitted) reject(new Error('V6 worker pool is shut down'));
    });
}

// Reads a stream that never ends, line by line, on a worker thread. Callbacks run on the main thread. The reader notices close() at
// the next line, so the server must send something now and then; readTimeout ends a connection that went silent.
export function streamLines(options) {
    const state = { open: true };
    const end = (why) => scheduleMain(() => state.open && ((state.open = false), options.onEnd(why)), 0);
    executeAsync(
        () => {
            let connection = null;
            let reader = null;
            try {
                connection = new JavaURL(options.url).openConnection();
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(options.readTimeout);
                const headers = options.headers || {};
                Object.keys(headers).forEach((name) => connection.setRequestProperty(name, String(headers[name])));
                const status = Number(connection.getResponseCode());
                if (status !== 200) return end('HTTP ' + status);
                reader = new BufferedReader(new InputStreamReader(connection.getInputStream(), 'UTF-8'));
                scheduleMain(() => state.open && options.onOpen(), 0);
                let line;
                while (state.open && !unloaded && (line = reader.readLine()) !== null) {
                    const text = String(line);
                    if (text) scheduleMain(() => state.open && options.onLine(text), 0);
                }
                return end('closed by the server');
            } finally {
                try {
                    if (reader) reader.close();
                } catch (e) {}
                try {
                    if (connection) connection.disconnect();
                } catch (e) {}
            }
        },
        (error) => state.open && ((state.open = false), options.onEnd(String((error && error.message) || error)))
    );
    return { close: () => (state.open = false) };
}

// World / game teardown
register('worldUnload', () => {
    cancelWorldScopedTasks();
    activeInboxes.forEach((inbox) => inbox._clearOnWorldUnload());
});

register('gameUnload', () => {
    unloaded = true;
    scheduledTasks = [];
    mainQueue.clear();
    if (mainQueueTrigger && mainQueueTrigger.isRegistered()) mainQueueTrigger.unregister();
    if (schedulerTickTrigger && schedulerTickTrigger.isRegistered()) schedulerTickTrigger.unregister();
    Array.from(activeInboxes).forEach((inbox) => inbox.stop());
    activeInboxes.clear();
    workerPool.shutdownNow();
});
