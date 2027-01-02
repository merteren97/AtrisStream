use aes::Aes128;
use cbc::cipher::{
    block_padding::{NoPadding, Pkcs7},
    BlockDecryptMut, KeyIvInit,
};
use url::Url;

type Aes128CbcDec = cbc::Decryptor<Aes128>;

pub const TS_PACKET_SIZE: usize = 188;
pub const TS_SYNC_BYTE: u8 = 0x47;
pub const PTS_MODULO: i64 = 1i64 << 33;
pub const PTS_HALF_MODULO: i64 = 1i64 << 32;
pub const TICKS_PER_MS: i64 = 90;

/// Deadzone below which auto-alignment does nothing (keeps zero-overhead passthrough).
pub const AUTO_SYNC_DEADZONE_MS: i64 = 80;
/// Maximum plausible baked-in PTS shift to auto-correct (fail-open beyond this).
pub const AUTO_SYNC_MAX_MS: i64 = 15_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShiftMode {
    /// Separate audio-only or video-only TS rendition: shift PES PTS/DTS and PCR/OPCR.
    AllStreams,
    /// Muxed TS: shift only audio PES PTS/DTS (positive delay).
    AudioOnlyInMuxed,
    /// Muxed TS: shift only video PES PTS/DTS (positive shift == audio plays earlier).
    VideoOnlyInMuxed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HlsKeySpec {
    pub method: String,
    pub uri: Option<String>,
    pub iv: Option<[u8; 16]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirstSegmentInfo {
    pub url: String,
    pub media_sequence: u64,
    pub key: Option<HlsKeySpec>,
    pub has_init_map: bool,
    pub has_unsupported_drm: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MasterRenditions {
    pub video_variants: Vec<String>,
    pub audio_renditions: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TsFirstTimestamps {
    pub video_pts: Option<u64>,
    pub video_dts: Option<u64>,
    pub audio_pts: Option<u64>,
    pub any_pts: Option<u64>,
}

impl TsFirstTimestamps {
    pub fn video_reference(&self) -> Option<u64> {
        self.video_dts.or(self.video_pts).or(self.any_pts)
    }

    pub fn audio_reference(&self) -> Option<u64> {
        self.audio_pts.or(self.any_pts)
    }
}

pub fn decode_pes_timestamp(bytes: &[u8]) -> Option<u64> {
    if bytes.len() < 5 {
        return None;
    }
    // Check marker bits (bit 0 of bytes 0, 2, 4 must be 1)
    if (bytes[0] & 0x01) == 0 || (bytes[2] & 0x01) == 0 || (bytes[4] & 0x01) == 0 {
        return None;
    }
    let b0 = ((bytes[0] >> 1) & 0x07) as u64;
    let b1 = bytes[1] as u64;
    let b2 = ((bytes[2] >> 1) & 0x7F) as u64;
    let b3 = bytes[3] as u64;
    let b4 = ((bytes[4] >> 1) & 0x7F) as u64;
    Some((b0 << 30) | (b1 << 22) | (b2 << 15) | (b3 << 7) | b4)
}

pub fn encode_pes_timestamp(bytes: &mut [u8], value: u64) {
    if bytes.len() < 5 {
        return;
    }
    let v = value & 0x1_FFFF_FFFF;
    let prefix = bytes[0] & 0xF0;
    bytes[0] = prefix | ((((v >> 30) & 0x07) as u8) << 1) | 0x01;
    bytes[1] = ((v >> 22) & 0xFF) as u8;
    bytes[2] = ((((v >> 15) & 0x7F) as u8) << 1) | 0x01;
    bytes[3] = ((v >> 7) & 0xFF) as u8;
    bytes[4] = (((v & 0x7F) as u8) << 1) | 0x01;
}

pub fn decode_pcr_base(bytes: &[u8]) -> Option<u64> {
    if bytes.len() < 6 {
        return None;
    }
    let base = ((bytes[0] as u64) << 25)
        | ((bytes[1] as u64) << 17)
        | ((bytes[2] as u64) << 9)
        | ((bytes[3] as u64) << 1)
        | (((bytes[4] >> 7) & 0x01) as u64);
    Some(base)
}

pub fn encode_pcr_base(bytes: &mut [u8], value: u64) {
    if bytes.len() < 6 {
        return;
    }
    let v = value & 0x1_FFFF_FFFF;
    bytes[0] = ((v >> 25) & 0xFF) as u8;
    bytes[1] = ((v >> 17) & 0xFF) as u8;
    bytes[2] = ((v >> 9) & 0xFF) as u8;
    bytes[3] = ((v >> 1) & 0xFF) as u8;
    bytes[4] = (bytes[4] & 0x7F) | (((v & 0x01) as u8) << 7);
}

/// Shift a 33-bit 90kHz timestamp by `delta_ticks`.
/// Guard against negative underflow near 0 (clamps to 0 instead of wrapping to 26.5 hours)
/// while still permitting normal modulo-2^33 wraparound when timestamps are near the 26.5h boundary.
pub fn shift_33bit_timestamp(ts: u64, delta_ticks: i64) -> u64 {
    let orig = (ts & 0x1_FFFF_FFFF) as i64;
    let shifted = orig + delta_ticks;
    if shifted < 0 {
        if orig < PTS_HALF_MODULO {
            0
        } else {
            (shifted.rem_euclid(PTS_MODULO)) as u64
        }
    } else if shifted >= PTS_MODULO {
        (shifted.rem_euclid(PTS_MODULO)) as u64
    } else {
        shifted as u64
    }
}

/// Signed 33-bit timestamp difference (`target - source`) in `[-2^32, 2^32)`.
pub fn signed_33bit_diff(target: u64, source: u64) -> i64 {
    let mut diff = (target & 0x1_FFFF_FFFF) as i64 - (source & 0x1_FFFF_FFFF) as i64;
    if diff >= PTS_HALF_MODULO {
        diff -= PTS_MODULO;
    } else if diff < -PTS_HALF_MODULO {
        diff += PTS_MODULO;
    }
    diff
}

/// Compute the auto-alignment shift (in 90kHz ticks) to add to the audio rendition
/// so its start aligns with `video_ref_pts`. Returns `0` when within deadzone or implausible.
pub fn compute_auto_audio_delta_ticks(video_ref_pts: u64, audio_first_pts: u64) -> i64 {
    let delta_ticks = signed_33bit_diff(video_ref_pts, audio_first_pts);
    let delta_ms = delta_ticks / TICKS_PER_MS;
    if delta_ms.abs() < AUTO_SYNC_DEADZONE_MS || delta_ms.abs() > AUTO_SYNC_MAX_MS {
        0
    } else {
        delta_ticks
    }
}

fn find_ts_sync_offset(buf: &[u8]) -> Option<usize> {
    if buf.len() < TS_PACKET_SIZE {
        return None;
    }
    if buf[0] == TS_SYNC_BYTE
        && (buf.len() < TS_PACKET_SIZE * 2 || buf[TS_PACKET_SIZE] == TS_SYNC_BYTE)
    {
        return Some(0);
    }
    let search_limit = buf.len().saturating_sub(TS_PACKET_SIZE * 2).min(4096);
    for i in 0..=search_limit {
        if buf[i] == TS_SYNC_BYTE
            && buf[i + TS_PACKET_SIZE] == TS_SYNC_BYTE
            && (i + TS_PACKET_SIZE * 2 >= buf.len() || buf[i + TS_PACKET_SIZE * 2] == TS_SYNC_BYTE)
        {
            return Some(i);
        }
    }
    None
}

fn is_audio_stream_id(stream_id: u8) -> bool {
    (0xC0..=0xDF).contains(&stream_id) || stream_id == 0xBD
}

fn is_video_stream_id(stream_id: u8) -> bool {
    (0xE0..=0xEF).contains(&stream_id)
}

pub fn extract_first_ts_timestamps(buf: &[u8]) -> Option<TsFirstTimestamps> {
    let start = find_ts_sync_offset(buf)?;
    let mut out = TsFirstTimestamps::default();
    let mut offset = start;

    while offset + TS_PACKET_SIZE <= buf.len() {
        let pkt = &buf[offset..offset + TS_PACKET_SIZE];
        offset += TS_PACKET_SIZE;
        if pkt[0] != TS_SYNC_BYTE {
            continue;
        }
        let pusi = (pkt[1] & 0x40) != 0;
        if !pusi {
            continue;
        }
        let afc = (pkt[3] >> 4) & 0x03;
        if afc != 1 && afc != 3 {
            continue;
        }
        let payload_off = if afc == 3 {
            let af_len = pkt[4] as usize;
            5 + af_len
        } else {
            4
        };
        if payload_off + 14 > TS_PACKET_SIZE {
            continue;
        }
        let pes = &pkt[payload_off..];
        if pes[0] != 0x00 || pes[1] != 0x00 || pes[2] != 0x01 {
            continue;
        }
        let stream_id = pes[3];
        if !is_audio_stream_id(stream_id) && !is_video_stream_id(stream_id) {
            continue;
        }
        let pts_dts_flags = (pes[7] >> 6) & 0x03;
        let pts = if pts_dts_flags == 0b10 || pts_dts_flags == 0b11 {
            decode_pes_timestamp(&pes[9..14])
        } else {
            None
        };
        let dts = if pts_dts_flags == 0b11 && pes.len() >= 19 {
            decode_pes_timestamp(&pes[14..19])
        } else {
            None
        };
        if let Some(p) = pts {
            if out.any_pts.is_none() {
                out.any_pts = Some(p);
            }
            if is_video_stream_id(stream_id) && out.video_pts.is_none() {
                out.video_pts = Some(p);
                out.video_dts = dts;
            } else if is_audio_stream_id(stream_id) && out.audio_pts.is_none() {
                out.audio_pts = Some(p);
            }
        }
        if out.video_pts.is_some() && out.audio_pts.is_some() {
            break;
        }
    }

    if out.any_pts.is_some() {
        Some(out)
    } else {
        None
    }
}

/// Shift MPEG-TS PES PTS/DTS (and PCR/OPCR for `AllStreams`) timestamps in place.
/// Returns the number of timestamp fields updated.
pub fn shift_mpegts_timestamps(buf: &mut [u8], delta_ticks: i64, mode: ShiftMode) -> usize {
    if delta_ticks == 0 {
        return 0;
    }
    let Some(start) = find_ts_sync_offset(buf) else {
        return 0;
    };
    let mut updated = 0usize;
    let mut offset = start;

    while offset + TS_PACKET_SIZE <= buf.len() {
        let pkt = &mut buf[offset..offset + TS_PACKET_SIZE];
        offset += TS_PACKET_SIZE;
        if pkt[0] != TS_SYNC_BYTE {
            continue;
        }
        let afc = (pkt[3] >> 4) & 0x03;

        // Shift PCR / OPCR in adaptation field for standalone renditions
        if mode == ShiftMode::AllStreams && (afc == 2 || afc == 3) {
            let af_len = pkt[4] as usize;
            if af_len >= 7 && 5 + af_len <= TS_PACKET_SIZE {
                let flags = pkt[5];
                let mut af_cursor = 6usize;
                if (flags & 0x10) != 0 && af_cursor + 6 <= 5 + af_len {
                    if let Some(pcr) = decode_pcr_base(&pkt[af_cursor..af_cursor + 6]) {
                        let next_pcr = shift_33bit_timestamp(pcr, delta_ticks);
                        encode_pcr_base(&mut pkt[af_cursor..af_cursor + 6], next_pcr);
                        updated += 1;
                    }
                    af_cursor += 6;
                }
                if (flags & 0x08) != 0 && af_cursor + 6 <= 5 + af_len {
                    if let Some(opcr) = decode_pcr_base(&pkt[af_cursor..af_cursor + 6]) {
                        let next_opcr = shift_33bit_timestamp(opcr, delta_ticks);
                        encode_pcr_base(&mut pkt[af_cursor..af_cursor + 6], next_opcr);
                        updated += 1;
                    }
                }
            }
        }

        // Shift PES PTS / DTS
        let pusi = (pkt[1] & 0x40) != 0;
        if !pusi || (afc != 1 && afc != 3) {
            continue;
        }
        let payload_off = if afc == 3 {
            let af_len = pkt[4] as usize;
            5 + af_len
        } else {
            4
        };
        if payload_off + 14 > TS_PACKET_SIZE {
            continue;
        }
        let pes = &mut pkt[payload_off..];
        if pes[0] != 0x00 || pes[1] != 0x00 || pes[2] != 0x01 {
            continue;
        }
        let stream_id = pes[3];
        let should_shift = match mode {
            ShiftMode::AllStreams => is_audio_stream_id(stream_id) || is_video_stream_id(stream_id),
            ShiftMode::AudioOnlyInMuxed => is_audio_stream_id(stream_id),
            ShiftMode::VideoOnlyInMuxed => is_video_stream_id(stream_id),
        };
        if !should_shift {
            continue;
        }
        let pts_dts_flags = (pes[7] >> 6) & 0x03;
        if pts_dts_flags == 0b10 || pts_dts_flags == 0b11 {
            if let Some(pts) = decode_pes_timestamp(&pes[9..14]) {
                let next_pts = shift_33bit_timestamp(pts, delta_ticks);
                encode_pes_timestamp(&mut pes[9..14], next_pts);
                updated += 1;
            }
        }
        if pts_dts_flags == 0b11 && pes.len() >= 19 {
            if let Some(dts) = decode_pes_timestamp(&pes[14..19]) {
                let next_dts = shift_33bit_timestamp(dts, delta_ticks);
                encode_pes_timestamp(&mut pes[14..19], next_dts);
                updated += 1;
            }
        }
    }

    updated
}

pub fn decrypt_aes128_cbc_full(
    ciphertext: &[u8],
    key: &[u8; 16],
    iv: &[u8; 16],
) -> Result<Vec<u8>, String> {
    if ciphertext.is_empty() || ciphertext.len() % 16 != 0 {
        return Err(format!(
            "Invalid AES-128-CBC ciphertext length: {}",
            ciphertext.len()
        ));
    }
    let mut buf = ciphertext.to_vec();
    let decrypted = Aes128CbcDec::new_from_slices(key, iv)
        .map_err(|e| format!("AES-128 init error: {e}"))?
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "AES-128-CBC PKCS7 unpadding failed".to_string())?;
    let len = decrypted.len();
    buf.truncate(len);
    Ok(buf)
}

pub fn decrypt_aes128_cbc_prefix(
    prefix: &[u8],
    key: &[u8; 16],
    iv: &[u8; 16],
) -> Result<Vec<u8>, String> {
    let aligned = prefix.len() & !15usize;
    if aligned == 0 {
        return Err("Ciphertext prefix shorter than 16 bytes".to_string());
    }
    let mut buf = prefix[..aligned].to_vec();
    Aes128CbcDec::new_from_slices(key, iv)
        .map_err(|e| format!("AES-128 init error: {e}"))?
        .decrypt_padded_mut::<NoPadding>(&mut buf)
        .map_err(|_| "AES-128-CBC prefix decrypt failed".to_string())?;
    Ok(buf)
}

pub fn iv_from_media_sequence(seq: u64) -> [u8; 16] {
    let mut iv = [0u8; 16];
    iv[8..16].copy_from_slice(&seq.to_be_bytes());
    iv
}

pub fn parse_hex_iv(raw: &str) -> Option<[u8; 16]> {
    let hex = raw
        .trim()
        .strip_prefix("0x")
        .or_else(|| raw.trim().strip_prefix("0X"))?;
    if hex.is_empty() || hex.len() > 32 {
        return None;
    }
    let padded = format!("{hex:0>32}");
    let mut iv = [0u8; 16];
    for i in 0..16 {
        iv[i] = u8::from_str_radix(&padded[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(iv)
}

fn extract_m3u8_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    let bytes = attrs.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i] == b',' || bytes[i].is_ascii_whitespace()) {
            i += 1;
        }
        let k_start = i;
        while i < bytes.len() && bytes[i] != b'=' && bytes[i] != b',' {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        let name = attrs[k_start..i].trim();
        i += 1; // skip '='
        let val = if i < bytes.len() && bytes[i] == b'"' {
            i += 1;
            let v_start = i;
            while i < bytes.len() && bytes[i] != b'"' {
                i += 1;
            }
            let slice = &attrs[v_start..i];
            if i < bytes.len() {
                i += 1;
            }
            slice
        } else {
            let v_start = i;
            while i < bytes.len() && bytes[i] != b',' {
                i += 1;
            }
            attrs[v_start..i].trim()
        };
        if name.eq_ignore_ascii_case(key) {
            return Some(val);
        }
    }
    None
}

fn resolve_m3u8_url(base: Option<&Url>, target: &str) -> String {
    if let Some(b) = base {
        if let Ok(joined) = b.join(target) {
            return joined.to_string();
        }
    }
    target.to_string()
}

pub fn parse_ext_x_key(line: &str, base: Option<&Url>) -> Option<HlsKeySpec> {
    let attrs = line.strip_prefix("#EXT-X-KEY:")?;
    let method = extract_m3u8_attr(attrs, "METHOD")?.to_ascii_uppercase();
    let uri = extract_m3u8_attr(attrs, "URI").map(|u| resolve_m3u8_url(base, u));
    let iv = extract_m3u8_attr(attrs, "IV").and_then(parse_hex_iv);
    Some(HlsKeySpec { method, uri, iv })
}

pub fn parse_master_renditions(playlist: &str, base_url: &str) -> MasterRenditions {
    let base = Url::parse(base_url).ok();
    let mut out = MasterRenditions::default();
    let mut expect_variant_uri = false;

    for raw in playlist.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(attrs) = line.strip_prefix("#EXT-X-MEDIA:") {
            let is_audio = extract_m3u8_attr(attrs, "TYPE")
                .is_some_and(|t| t.eq_ignore_ascii_case("AUDIO"));
            if is_audio {
                if let Some(uri) = extract_m3u8_attr(attrs, "URI") {
                    if !uri.trim().is_empty() {
                        let resolved = resolve_m3u8_url(base.as_ref(), uri.trim());
                        if !out.audio_renditions.contains(&resolved) {
                            out.audio_renditions.push(resolved);
                        }
                    }
                }
            }
            expect_variant_uri = false;
        } else if line.starts_with("#EXT-X-STREAM-INF:") {
            expect_variant_uri = true;
        } else if line.starts_with('#') {
            // Keep expect_variant_uri if another tag appears? Per HLS spec URI follows STREAM-INF.
            if !line.starts_with("#EXT-X-I-FRAME-STREAM-INF") {
                expect_variant_uri = false;
            }
        } else if expect_variant_uri {
            let resolved = resolve_m3u8_url(base.as_ref(), line);
            if !out.video_variants.contains(&resolved) {
                out.video_variants.push(resolved);
            }
            expect_variant_uri = false;
        }
    }

    out
}

pub fn parse_first_segment(playlist: &str, base_url: &str) -> Option<FirstSegmentInfo> {
    let base = Url::parse(base_url).ok();
    let mut media_sequence = 0u64;
    let mut active_key: Option<HlsKeySpec> = None;
    let mut has_init_map = false;
    let mut has_unsupported_drm = false;

    for raw in playlist.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(val) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            media_sequence = val.trim().parse::<u64>().unwrap_or(0);
        } else if line.starts_with("#EXT-X-MAP:") {
            has_init_map = true;
        } else if line.starts_with("#EXT-X-KEY:") {
            if let Some(spec) = parse_ext_x_key(line, base.as_ref()) {
                if spec.method == "NONE" {
                    active_key = None;
                } else if spec.method == "AES-128" {
                    active_key = Some(spec);
                } else {
                    has_unsupported_drm = true;
                    active_key = Some(spec);
                }
            }
        } else if !line.starts_with('#') {
            return Some(FirstSegmentInfo {
                url: resolve_m3u8_url(base.as_ref(), line),
                media_sequence,
                key: active_key,
                has_init_map,
                has_unsupported_drm,
            });
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use cbc::cipher::BlockEncryptMut;

    type Aes128CbcEnc = cbc::Encryptor<Aes128>;

    fn make_ts_pes_packet(
        pid: u16,
        stream_id: u8,
        pts: u64,
        dts: Option<u64>,
        pcr: Option<u64>,
    ) -> [u8; TS_PACKET_SIZE] {
        let mut pkt = [0xFFu8; TS_PACKET_SIZE];
        pkt[0] = TS_SYNC_BYTE;
        pkt[1] = 0x40 | (((pid >> 8) & 0x1F) as u8);
        pkt[2] = (pid & 0xFF) as u8;

        let payload_off = if let Some(pcr_val) = pcr {
            pkt[3] = 0x30; // afc = 3 (adaptation + payload)
            pkt[4] = 7; // af_len = 7 (1 flags + 6 pcr)
            pkt[5] = 0x10; // PCR flag
            pkt[6..12].copy_from_slice(&[0, 0, 0, 0, 0x7E, 0x00]);
            encode_pcr_base(&mut pkt[6..12], pcr_val);
            12
        } else {
            pkt[3] = 0x10; // afc = 1 (payload only)
            4
        };

        let pes = &mut pkt[payload_off..];
        pes[0] = 0x00;
        pes[1] = 0x00;
        pes[2] = 0x01;
        pes[3] = stream_id;
        pes[4] = 0x00;
        pes[5] = 0x00;
        pes[6] = 0x80;
        if let Some(dts_val) = dts {
            pes[7] = 0xC0; // PTS + DTS
            pes[8] = 10;
            pes[9] = 0x31;
            pes[14] = 0x11;
            encode_pes_timestamp(&mut pes[9..14], pts);
            encode_pes_timestamp(&mut pes[14..19], dts_val);
        } else {
            pes[7] = 0x80; // PTS only
            pes[8] = 5;
            pes[9] = 0x21;
            encode_pes_timestamp(&mut pes[9..14], pts);
        }
        pkt
    }

    #[test]
    fn pes_timestamp_roundtrip_and_marker_bits() {
        let mut buf = [0x21, 0, 0x01, 0, 0x01];
        let ts = 126_000u64; // 1.400s
        encode_pes_timestamp(&mut buf, ts);
        assert_eq!(buf[0] & 0xF0, 0x20);
        assert_eq!(decode_pes_timestamp(&buf), Some(ts));

        let large = (1u64 << 33) - 1;
        encode_pes_timestamp(&mut buf, large);
        assert_eq!(decode_pes_timestamp(&buf), Some(large));
    }

    #[test]
    fn pcr_base_roundtrip_preserves_reserved_and_ext() {
        let mut buf = [0, 0, 0, 0, 0x7E, 0xAB];
        encode_pcr_base(&mut buf, 212_040);
        assert_eq!(decode_pcr_base(&buf), Some(212_040));
        assert_eq!(buf[4] & 0x7F, 0x7E);
        assert_eq!(buf[5], 0xAB);
    }

    #[test]
    fn auto_delta_matches_one_piece_and_ignores_control_titles() {
        // One Piece: vDTS = 1.400s (126000), aPTS = 2.356s (212040)
        let delta = compute_auto_audio_delta_ticks(126_000, 212_040);
        assert_eq!(delta, -86_040);

        // Control title: vDTS = 1.400s, aPTS = 1.400s (or within 80ms)
        assert_eq!(compute_auto_audio_delta_ticks(126_000, 126_000), 0);
        assert_eq!(compute_auto_audio_delta_ticks(126_000, 126_000 + 4_500), 0);

        // Insane 30s diff -> fail-open 0
        assert_eq!(compute_auto_audio_delta_ticks(126_000, 126_000 + 2_700_000), 0);
    }

    #[test]
    fn shift_standalone_audio_ts_updates_pts_and_pcr_without_underflow() {
        let mut ts = Vec::new();
        ts.extend_from_slice(&make_ts_pes_packet(
            0x101,
            0xC0,
            212_040, // 2.356s
            None,
            Some(203_040), // 2.256s
        ));
        let count = shift_mpegts_timestamps(&mut ts, -86_040, ShiftMode::AllStreams);
        assert_eq!(count, 2); // PCR + PTS
        let parsed = extract_first_ts_timestamps(&ts).expect("timestamps");
        assert_eq!(parsed.audio_pts, Some(126_000)); // 1.400s exact!
        assert_eq!(decode_pcr_base(&ts[6..12]), Some(117_000));
    }

    #[test]
    fn shift_muxed_audio_only_leaves_video_and_pcr_intact() {
        let mut ts = Vec::new();
        ts.extend_from_slice(&make_ts_pes_packet(
            0x100,
            0xE0,
            133_470,
            Some(126_000),
            Some(120_000),
        ));
        ts.extend_from_slice(&make_ts_pes_packet(0x101, 0xC0, 126_000, None, None));

        let count = shift_mpegts_timestamps(&mut ts, 45_000, ShiftMode::AudioOnlyInMuxed);
        assert_eq!(count, 1);
        let parsed = extract_first_ts_timestamps(&ts).expect("timestamps");
        assert_eq!(parsed.video_pts, Some(133_470));
        assert_eq!(parsed.video_dts, Some(126_000));
        assert_eq!(decode_pcr_base(&ts[6..12]), Some(120_000));
        assert_eq!(parsed.audio_pts, Some(171_000));
    }

    #[test]
    fn aes128_cbc_full_and_prefix_decryption_work() {
        let key = [0x11u8; 16];
        let iv = iv_from_media_sequence(7);
        let mut plain = Vec::new();
        plain.extend_from_slice(&make_ts_pes_packet(0x101, 0xC0, 212_040, None, None));
        plain.extend_from_slice(&make_ts_pes_packet(0x101, 0xC0, 214_040, None, None));

        let mut ct = vec![0u8; plain.len() + 16];
        ct[..plain.len()].copy_from_slice(&plain);
        let ct_len = Aes128CbcEnc::new_from_slices(&key, &iv)
            .unwrap()
            .encrypt_padded_mut::<Pkcs7>(&mut ct, plain.len())
            .unwrap()
            .len();
        ct.truncate(ct_len);

        let full = decrypt_aes128_cbc_full(&ct, &key, &iv).unwrap();
        assert_eq!(full, plain);

        // Prefix (first 208 bytes, aligned to 16 = 208 >= 188) extracts exact first PTS!
        let prefix = decrypt_aes128_cbc_prefix(&ct[..208], &key, &iv).unwrap();
        let parsed = extract_first_ts_timestamps(&prefix).expect("prefix timestamps");
        assert_eq!(parsed.audio_pts, Some(212_040));
    }

    #[test]
    fn parse_master_and_first_segment_with_aes128_key() {
        let master = "\
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",URI=\"audio_ja.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"English\",URI=\"audio_en.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO=\"a\"
video.m3u8
";
        let m = parse_master_renditions(master, "https://cdn.example/hls/master.m3u8");
        assert_eq!(m.video_variants, vec!["https://cdn.example/hls/video.m3u8"]);
        assert_eq!(
            m.audio_renditions,
            vec![
                "https://cdn.example/hls/audio_ja.m3u8",
                "https://cdn.example/hls/audio_en.m3u8"
            ]
        );

        let media = "\
#EXTM3U
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x0000000000000000000000000000002a
#EXTINF:4.0,
seg-5.png
";
        let seg = parse_first_segment(media, "https://cdn.example/hls/audio_ja.m3u8").unwrap();
        assert_eq!(seg.url, "https://cdn.example/hls/seg-5.png");
        assert_eq!(seg.media_sequence, 5);
        assert!(!seg.has_init_map);
        let key = seg.key.unwrap();
        assert_eq!(key.method, "AES-128");
        assert_eq!(key.uri.as_deref(), Some("https://cdn.example/hls/key.bin"));
        assert_eq!(key.iv.unwrap()[15], 0x2a);
    }
}
