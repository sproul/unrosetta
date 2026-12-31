/** Ed25519 signed envelopes. The purpose is signed too, so one kind of document can never pass for another. */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { canonical_json } from "./canonical_json.ts";

export type Envelope_Purpose = "manifest" | "release" | "strategy_revision";
export type Signed_Envelope<Payload = unknown> = { purpose: Envelope_Purpose; payload: Payload; signature: string };

function get_signed_bytes(purpose: Envelope_Purpose, payload: unknown): Buffer {
    return Buffer.from(canonical_json({ purpose, payload }));
}

export function generate_signing_key_pair(): { private_key_pem: string; public_key_pem: string } {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    return {
        private_key_pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        public_key_pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    };
}

export function sign_envelope<Payload>(purpose: Envelope_Purpose, payload: Payload, private_key_pem: string): Signed_Envelope<Payload> {
    const signature = sign(null, get_signed_bytes(purpose, payload), createPrivateKey(private_key_pem)).toString("base64");
    return { purpose, payload, signature };
}

function is_envelope(value: unknown): value is Signed_Envelope {
    return typeof value === "object" && value !== null && "payload" in value
        && "signature" in value && typeof value.signature === "string";
}

/** Throws unless the signature is valid for exactly this purpose; there is no unverified path to the payload. */
export function open_envelope<Payload>(purpose: Envelope_Purpose, envelope: unknown, public_key_pem: string): Payload {
    if (!is_envelope(envelope)) throw new Error(`FAIL malformed ${purpose} envelope`);
    const signature = Buffer.from(envelope.signature, "base64");
    if (!verify(null, get_signed_bytes(purpose, envelope.payload), createPublicKey(public_key_pem), signature)) {
        throw new Error(`FAIL invalid signature on ${purpose}`);
    }
    return envelope.payload as Payload;
}
