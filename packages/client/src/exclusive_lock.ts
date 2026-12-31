import { closeSync, constants, openSync } from "node:fs";
import { make_private_directory } from "./file_system.ts";
import { layout, state_path } from "./layout.ts";

/** From macOS <sys/fcntl.h>; Node does not name it. The kernel drops the lock when the process ends, however it ends. */
const O_EXLOCK = 0x20;
const LOCK_FLAGS = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK;

function acquire_lock(): number {
    make_private_directory(layout.state_directory);
    try {
        return openSync(state_path("lock"), LOCK_FLAGS, 0o600);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
        throw new Error("FAIL another Unrosetta process is changing software; try again when it is done");
    }
}

/** Only one process may change software or the attempt journal at a time; recovery relies on this. */
export function with_exclusive_lock<Result>(action: () => Result): Result {
    const descriptor = acquire_lock();
    try {
        return action();
    } finally {
        closeSync(descriptor);
    }
}
