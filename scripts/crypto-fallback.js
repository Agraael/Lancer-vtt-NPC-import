const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

function _rotr(value, bits)
{
    return (value >>> bits) | (value << (32 - bits));
}

function _sha256(bytes)
{
    const length = bytes.length;
    const padded = new Uint8Array(((length + 72) >> 6) << 6);
    padded.set(bytes);
    padded[length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
    view.setUint32(padded.length - 4, (length << 3) >>> 0);

    const hash = new Uint32Array(SHA256_INIT);
    const words = new Uint32Array(64);
    for (let offset = 0; offset < padded.length; offset += 64)
    {
        for (let index = 0; index < 16; index++)
            words[index] = view.getUint32(offset + index * 4);
        for (let index = 16; index < 64; index++)
        {
            const w15 = words[index - 15];
            const w2 = words[index - 2];
            words[index] = words[index - 16] + (_rotr(w15, 7) ^ _rotr(w15, 18) ^ (w15 >>> 3)) + words[index - 7] + (_rotr(w2, 17) ^ _rotr(w2, 19) ^ (w2 >>> 10));
        }

        let [stateA, stateB, stateC, stateD, stateE, stateF, stateG, stateH] = hash;
        for (let round = 0; round < 64; round++)
        {
            const t1 = (stateH + (_rotr(stateE, 6) ^ _rotr(stateE, 11) ^ _rotr(stateE, 25)) + ((stateE & stateF) ^ (~stateE & stateG)) + SHA256_K[round] + words[round]) | 0;
            const t2 = ((_rotr(stateA, 2) ^ _rotr(stateA, 13) ^ _rotr(stateA, 22)) + ((stateA & stateB) ^ (stateA & stateC) ^ (stateB & stateC))) | 0;
            stateH = stateG;
            stateG = stateF;
            stateF = stateE;
            stateE = (stateD + t1) | 0;
            stateD = stateC;
            stateC = stateB;
            stateB = stateA;
            stateA = (t1 + t2) | 0;
        }

        hash[0] += stateA;
        hash[1] += stateB;
        hash[2] += stateC;
        hash[3] += stateD;
        hash[4] += stateE;
        hash[5] += stateF;
        hash[6] += stateG;
        hash[7] += stateH;
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    hash.forEach((word, index) => outView.setUint32(index * 4, word));
    return out;
}

function _hmacSha256(keyBytes, dataBytes)
{
    const block = new Uint8Array(64);
    block.set(keyBytes.length > 64 ? _sha256(keyBytes) : keyBytes);
    const inner = new Uint8Array(64 + dataBytes.length);
    const outer = new Uint8Array(64 + 32);
    for (let index = 0; index < 64; index++)
    {
        inner[index] = block[index] ^ 0x36;
        outer[index] = block[index] ^ 0x5c;
    }

    inner.set(dataBytes, 64);
    outer.set(_sha256(inner), 64);
    return _sha256(outer);
}

export async function sha256(bytes)
{
    if (!crypto.subtle)
        return _sha256(bytes);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

export async function hmacSha256(keyBytes, dataBytes)
{
    if (!crypto.subtle)
        return _hmacSha256(keyBytes, dataBytes);
    const key = await crypto.subtle.importKey(
        "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    return new Uint8Array(await crypto.subtle.sign("HMAC", key, dataBytes));
}

export function randomUUID()
{
    if (typeof crypto.randomUUID === "function")
        return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
