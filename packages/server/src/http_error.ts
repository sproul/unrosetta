/** An error whose message is safe to show to the caller. */
export class Http_Error extends Error {
    readonly status: number;
    readonly details: string[];

    constructor(status: number, message: string, details: string[] = []) {
        super(message);
        this.status = status;
        this.details = details;
    }
}
