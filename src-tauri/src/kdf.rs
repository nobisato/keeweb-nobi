//! Argon2, run natively because the interface's CSP forbids WebAssembly.
use argon2::{Algorithm, Argon2, Params, Version};

pub const MAX_MEMORY_KIB: u32 = 2 * 1024 * 1024;
/// Memory times passes, in KiB. 64 GiB is about a hundred times our own setting and takes up to a minute.
pub const MAX_WORK_KIB: u64 = 64 * 1024 * 1024;

#[allow(clippy::too_many_arguments)]
pub fn hash(
    password: &[u8],
    salt: &[u8],
    memory_kib: u32,
    iterations: u32,
    length: usize,
    parallelism: u32,
    kind: u32,
    version: u32,
) -> Result<Vec<u8>, String> {
    // The values come from the vault's header, which an attacker may have written.
    let work = u64::from(memory_kib) * u64::from(iterations);
    if memory_kib > MAX_MEMORY_KIB || work > MAX_WORK_KIB || length > 1024 {
        return Err("kdf-too-large".into());
    }
    let alg = match kind {
        0 => Algorithm::Argon2d,
        2 => Algorithm::Argon2id,
        _ => return Err("kdf-unsupported".into()),
    };
    let version = Version::try_from(version).map_err(|_| "kdf-unsupported")?;
    let params = Params::new(memory_kib, iterations, parallelism, Some(length)).map_err(|e| e.to_string())?;
    let mut out = vec![0; length];
    Argon2::new(alg, version, params)
        .hash_password_into(password, salt, &mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn matches_reference_implementation() {
        // From the test suite of the reference C implementation (argon2id, v=19, t=2, m=2^16, p=1).
        let h = hash(b"password", b"somesalt", 65536, 2, 32, 1, 2, 0x13).unwrap();
        assert_eq!(hex(&h), "09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7");
    }

    #[test]
    fn rejects_hostile_headers() {
        assert!(hash(b"p", b"somesalt", u32::MAX, 1, 32, 1, 0, 0x13).is_err());
        assert!(hash(b"p", b"somesalt", 1024, 1, 32, 1, 1, 0x13).is_err());
        assert_eq!(hash(b"p", b"somesalt", 65536, u32::MAX, 32, 1, 2, 0x13).unwrap_err(), "kdf-too-large");
    }
}
