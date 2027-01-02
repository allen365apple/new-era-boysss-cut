// 最後更新：2027-01-02 13:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拆到一半取消，空的分軌資料夾也一起收掉
//! 分軌錄音：錄音機把混音和每支麥克風錄在同一個 WAV 的不同聲道，太長還會自動切成好幾個檔。
//!
//! 這裡做兩件事：把整份錄音讀一遍，看每個聲道最大聲到哪（都沒聲音的就是空的）；
//! 把要的聲道拆出來、幾個檔照順序接成一個，樣本原封不動搬過去。
//! 拆出來的是一般的單聲道或立體聲 WAV，播放、輸出、波形都照原本的路走。
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::pcm::{wav_of, Wav};

/// 一次讀這麼多格。
const BLOCK_FRAMES: usize = 16_384;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct ScanFile {
    pub path: String,
    pub frames: u64,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Scan {
    pub channels: u32,
    pub sample_rate: u32,
    pub files: Vec<ScanFile>,
    /// 每個聲道整份錄音裡最大聲的地方（dBFS）；完全沒聲音是 −200。
    pub peak_db: Vec<f32>,
}

/// 要拆出來的一條：一或兩個聲道（從 0 算），寫到哪裡。
#[derive(Debug, Deserialize, Clone)]
pub struct Pick {
    pub channels: Vec<u32>,
    pub out: String,
    /// 前面那幾個來源檔之前已經拆好、接好的那一份。有它就複製過來再往後接：又快，在 Mac 上前面那段也不用再占一次空間。
    #[serde(default)]
    pub base: Option<String>,
}

struct Source {
    path: String,
    f: File,
    w: Wav,
}

fn open(paths: &[String]) -> AppResult<Vec<Source>> {
    if paths.is_empty() {
        return Err(AppError::Invalid("沒有選檔案".into()));
    }
    let mut out: Vec<Source> = Vec::new();
    for p in paths {
        let mut f = File::open(p).map_err(|e| AppError::Io(format!("打不開 {p}：{e}")))?;
        let w = wav_of(&mut f)?.ok_or_else(|| AppError::Invalid(format!("分軌錄音要是沒壓縮的 WAV：{p}")))?;
        if let Some(first) = out.first() {
            if first.w.ch != w.ch || first.w.rate != w.rate || first.w.width() != w.width() || first.w.float() != w.float() {
                return Err(AppError::Invalid(format!("這幾個檔的格式不一樣，不是同一次錄音：{p}")));
            }
        }
        out.push(Source { path: p.clone(), f, w });
    }
    Ok(out)
}

/// 照順序把每個檔讀過一遍；each 拿到的是第幾個檔、整格整格的原始 byte。回 false = 被取消。
fn walk(srcs: &mut [Source], cancel: &AtomicBool, mut progress: impl FnMut(f64), mut each: impl FnMut(usize, &Wav, &[u8]) -> AppResult<()>) -> AppResult<bool> {
    let total: u64 = srcs.iter().map(|s| s.w.frames).sum::<u64>().max(1);
    let mut done = 0u64;
    let mut buf = Vec::new();
    for (i, s) in srcs.iter_mut().enumerate() {
        let step = s.w.ch * s.w.width();
        s.f.seek(SeekFrom::Start(s.w.data))?;
        let mut left = s.w.frames;
        while left > 0 {
            if cancel.load(Ordering::Relaxed) {
                return Ok(false);
            }
            let n = (left as usize).min(BLOCK_FRAMES);
            buf.resize(n * step, 0);
            s.f.read_exact(&mut buf)?;
            each(i, &s.w, &buf)?;
            left -= n as u64;
            done += n as u64;
            progress(done as f64 * 100.0 / total as f64);
        }
    }
    Ok(true)
}

/// 每個聲道最大聲到哪。被取消回 None。
pub fn scan(paths: &[String], cancel: &AtomicBool, progress: impl FnMut(f64)) -> AppResult<Option<Scan>> {
    let mut srcs = open(paths)?;
    let (ch, rate) = (srcs[0].w.ch, srcs[0].w.rate);
    let mut peak = vec![0f32; ch];
    let ok = walk(&mut srcs, cancel, progress, |_, w, bytes| {
        let one = w.width();
        for frame in bytes.chunks_exact(ch * one) {
            for (c, b) in frame.chunks_exact(one).enumerate() {
                let v = w.value(b).abs();
                if v > peak[c] {
                    peak[c] = v;
                }
            }
        }
        Ok(())
    })?;
    if !ok {
        return Ok(None);
    }
    Ok(Some(Scan {
        channels: ch as u32,
        sample_rate: rate,
        files: srcs.iter().map(|s| ScanFile { path: s.path.clone(), frames: s.w.frames }).collect(),
        peak_db: peak.iter().map(|&v| if v > 0.0 { 20.0 * v.log10() } else { -200.0 }).collect(),
    }))
}

/// 44 byte 的檔頭；長度先空著，寫完再回來填。
fn header(ch: u16, rate: u32, width: u16, float: bool, bytes: u32) -> [u8; 44] {
    let mut h = [0u8; 44];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + bytes).to_le_bytes());
    h[8..16].copy_from_slice(b"WAVEfmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&(if float { 3u16 } else { 1u16 }).to_le_bytes());
    h[22..24].copy_from_slice(&ch.to_le_bytes());
    h[24..28].copy_from_slice(&rate.to_le_bytes());
    h[28..32].copy_from_slice(&(rate * ch as u32 * width as u32).to_le_bytes());
    h[32..34].copy_from_slice(&(ch * width).to_le_bytes());
    h[34..36].copy_from_slice(&(width * 8).to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&bytes.to_le_bytes());
    h
}

/// base 剛好是前幾個來源檔接起來的那一份（格式、長度都對）：回是前幾個。對不起來回 0，從頭拆。
fn covered(srcs: &[Source], p: &Pick) -> usize {
    let fits = || -> Option<usize> {
        let mut f = File::open(p.base.as_ref()?).ok()?;
        let b = wav_of(&mut f).ok()??;
        let w = srcs[0].w;
        // 只認自己寫出來的檔：聲音從第 44 個 byte 開始、一路到檔尾
        let size = f.metadata().ok()?.len();
        if b.data != 44 || size != 44 + b.frames * (b.ch * b.width()) as u64 || b.ch != p.channels.len() || b.rate != w.rate || b.width() != w.width() || b.float() != w.float() {
            return None;
        }
        let mut sum = 0;
        srcs.iter().take(srcs.len() - 1).position(|s| {
            sum += s.w.frames;
            sum == b.frames
        })
    };
    fits().map_or(0, |i| i + 1)
}

/// 把要的聲道拆成各自的檔案（幾個來源檔照順序接起來）。被取消回 None，寫到一半的不留。
pub fn extract(paths: &[String], picks: &[Pick], cancel: &AtomicBool, progress: impl FnMut(f64)) -> AppResult<Option<Vec<String>>> {
    let mut srcs = open(paths)?;
    let w0 = srcs[0].w;
    let frames: u64 = srcs.iter().map(|s| s.w.frames).sum();
    if picks.is_empty() {
        return Ok(Some(Vec::new()));
    }
    for p in picks {
        if p.channels.is_empty() || p.channels.len() > 2 || p.channels.iter().any(|&c| c as usize >= w0.ch) {
            return Err(AppError::Invalid("要拆的聲道不對".into()));
        }
        if frames * (p.channels.len() * w0.width()) as u64 > (u32::MAX - 36) as u64 {
            return Err(AppError::Invalid("這份錄音太長，拆出來的檔案會超過 4 GB".into()));
        }
        if paths.iter().any(|x| Path::new(x) == Path::new(&p.out)) {
            return Err(AppError::Invalid("不能蓋掉原本的錄音".into()));
        }
    }
    let skip: Vec<usize> = picks.iter().map(|p| covered(&srcs, p)).collect();
    // 空間不夠就先講，不要寫到一半才失敗。Mac 的 APFS 複製檔案不占空間，只算新接上的
    let need = picks.iter().zip(&skip).map(|(p, &n)| srcs.iter().skip(if cfg!(target_os = "macos") { n } else { 0 }).map(|s| s.w.frames).sum::<u64>() * (p.channels.len() * w0.width()) as u64).sum();
    crate::disk::room_for(Path::new(&picks[0].out), need)?;
    // 每一條都已經有前面那幾個檔了：那幾個就不用再讀
    let first = skip.iter().copied().min().unwrap_or(0);
    let parts: Vec<PathBuf> = picks.iter().map(|p| PathBuf::from(format!("{}.part", p.out))).collect();
    let clean = |parts: &[PathBuf]| {
        parts.iter().for_each(|p| drop(std::fs::remove_file(p)));
        parts.iter().for_each(|p| crate::made::drop_empty(p));
    };
    let run = |srcs: &mut [Source], progress: &mut dyn FnMut(f64)| -> AppResult<bool> {
        let mut outs = Vec::new();
        for ((p, part), &n) in picks.iter().zip(&parts).zip(&skip) {
            if let Some(dir) = Path::new(&p.out).parent() {
                std::fs::create_dir_all(dir)?;
            }
            let _ = std::fs::remove_file(part);
            let mut file = match &p.base {
                Some(base) if n > 0 => {
                    std::fs::copy(base, part)?;
                    File::options().write(true).open(part)?
                }
                _ => File::create(part)?,
            };
            file.seek(SeekFrom::Start(0))?;
            let mut f = BufWriter::with_capacity(1 << 20, file);
            let bytes = (frames * (p.channels.len() * w0.width()) as u64) as u32;
            f.write_all(&header(p.channels.len() as u16, w0.rate, w0.width() as u16, w0.float(), bytes))?;
            f.seek(SeekFrom::End(0))?;
            outs.push(f);
        }
        let one = w0.width();
        let step = w0.ch * one;
        let mut tmp: Vec<Vec<u8>> = picks.iter().map(|_| Vec::new()).collect();
        let ok = walk(&mut srcs[first..], cancel, |pct| progress(pct), |i, _, bytes| {
            for (((p, t), o), &n) in picks.iter().zip(tmp.iter_mut()).zip(outs.iter_mut()).zip(&skip) {
                if first + i < n {
                    continue;
                }
                t.clear();
                for frame in bytes.chunks_exact(step) {
                    for &c in &p.channels {
                        let at = c as usize * one;
                        t.extend_from_slice(&frame[at..at + one]);
                    }
                }
                o.write_all(t)?;
            }
            Ok(())
        })?;
        for mut o in outs {
            o.flush()?;
        }
        Ok(ok)
    };
    let mut progress = progress;
    match run(&mut srcs, &mut progress) {
        Ok(true) => {}
        Ok(false) => {
            clean(&parts);
            return Ok(None);
        }
        Err(e) => {
            clean(&parts);
            return Err(e);
        }
    }
    for (p, part) in picks.iter().zip(&parts) {
        std::fs::rename(part, &p.out)?;
    }
    Ok(Some(picks.iter().map(|p| p.out.clone()).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每個測試自己的資料夾。
    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("aicut-stems-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// 三聲道 16 位元：第 0 聲道是 100、200…，第 1 聲道全 0，第 2 聲道是負的。
    fn poly(dir: &Path, name: &str, start: i16, frames: usize) -> String {
        let p = dir.join(name);
        let mut data = Vec::new();
        for i in 0..frames {
            let v = start + i as i16;
            for s in [v, 0, -v] {
                data.extend_from_slice(&s.to_le_bytes());
            }
        }
        let mut bytes = header(3, 48_000, 2, false, data.len() as u32).to_vec();
        bytes.extend_from_slice(&data);
        std::fs::write(&p, bytes).unwrap();
        p.to_string_lossy().into_owned()
    }

    fn samples(path: &str) -> (u16, Vec<i16>) {
        let r = hound::WavReader::open(path).unwrap();
        (r.spec().channels, r.into_samples::<i16>().map(|s| s.unwrap()).collect())
    }

    #[test]
    fn empty_channels_show_up_as_silent() {
        let dir = tmp("scan");
        let (a, b) = (poly(dir.as_path(), "a.wav", 100, 4), poly(dir.as_path(), "b.wav", 200, 3));
        let s = scan(&[a.clone(), b], &AtomicBool::new(false), |_| {}).unwrap().unwrap();
        assert_eq!((s.channels, s.sample_rate), (3, 48_000));
        assert_eq!(s.files.iter().map(|f| f.frames).collect::<Vec<_>>(), vec![4, 3]);
        assert!(s.peak_db[0] > -50.0 && s.peak_db[2] > -50.0);
        assert_eq!(s.peak_db[1], -200.0);
        assert!(scan(&[a], &AtomicBool::new(true), |_| {}).unwrap().is_none());
    }

    #[test]
    fn picked_channels_are_copied_exactly_and_files_are_joined() {
        let dir = tmp("extract");
        let (a, b) = (poly(dir.as_path(), "a.wav", 100, 4), poly(dir.as_path(), "b.wav", 200, 3));
        let out = |n: &str| dir.as_path().join("拆").join(n).to_string_lossy().into_owned();
        let picks = [Pick { channels: vec![2], out: out("mic.wav"), base: None }, Pick { channels: vec![0, 2], out: out("pair.wav"), base: None }];
        let mut last = 0.0;
        let done = extract(&[a.clone(), b.clone()], &picks, &AtomicBool::new(false), |p| last = p).unwrap().unwrap();
        assert_eq!(done, vec![out("mic.wav"), out("pair.wav")]);
        assert_eq!(last, 100.0);
        assert_eq!(samples(&out("mic.wav")), (1, vec![-100, -101, -102, -103, -200, -201, -202]));
        assert_eq!(samples(&out("pair.wav")), (2, vec![100, -100, 101, -101, 102, -102, 103, -103, 200, -200, 201, -201, 202, -202]));
        // 拆出來的可以直接讀
        assert!(crate::pcm::Reader::open(Path::new(&out("mic.wav"))).unwrap().is_some());
    }

    #[test]
    fn joining_onto_what_was_already_split_gives_the_same_file() {
        let dir = tmp("base");
        let all = [poly(dir.as_path(), "a.wav", 100, 4), poly(dir.as_path(), "b.wav", 200, 3), poly(dir.as_path(), "c.wav", 300, 5)];
        let out = |n: &str| dir.as_path().join(n).to_string_lossy().into_owned();
        let go = |n: usize, picks: &[Pick]| extract(&all[..n], picks, &AtomicBool::new(false), |_| {}).unwrap().unwrap();
        let pick = |ch: Vec<u32>, to: &str, base: Option<String>| Pick { channels: ch, out: out(to), base };
        go(2, &[pick(vec![2], "m2.wav", None), pick(vec![0, 1], "p2.wav", None)]);
        let before = std::fs::read(out("m2.wav")).unwrap();
        go(3, &[pick(vec![2], "m3.wav", None), pick(vec![0, 1], "p3.wav", None)]);
        // 兩條都接著寫；一條接著寫、一條從頭；拿錯的（長度、聲道數對不起來、不存在）就從頭拆
        go(3, &[pick(vec![2], "m3b.wav", Some(out("m2.wav"))), pick(vec![0, 1], "p3b.wav", Some(out("p2.wav")))]);
        go(3, &[pick(vec![2], "m3c.wav", Some(out("m2.wav"))), pick(vec![0, 1], "p3c.wav", None)]);
        go(3, &[pick(vec![2], "m3d.wav", Some(out("p2.wav"))), pick(vec![0, 1], "p3d.wav", Some(out("沒有.wav")))]);
        for x in ["b", "c", "d"] {
            assert!(std::fs::read(out("m3.wav")).unwrap() == std::fs::read(out(&format!("m3{x}.wav"))).unwrap(), "麥克風 {x}");
            assert!(std::fs::read(out("p3.wav")).unwrap() == std::fs::read(out(&format!("p3{x}.wav"))).unwrap(), "混音 {x}");
        }
        // 拿來接的那一份沒有動到
        assert_eq!(before, std::fs::read(out("m2.wav")).unwrap());
    }

    #[test]
    fn bad_requests_are_refused_and_cancel_leaves_nothing() {
        let dir = tmp("refuse");
        let a = poly(dir.as_path(), "a.wav", 100, 4);
        let out = dir.as_path().join("x.wav").to_string_lossy().into_owned();
        let go = |ch: Vec<u32>, to: &str, stop: bool| extract(&[a.clone()], &[Pick { channels: ch, out: to.to_string(), base: None }], &AtomicBool::new(stop), |_| {});
        assert!(go(vec![3], &out, false).is_err());
        assert!(go(vec![0, 1, 2], &out, false).is_err());
        assert!(go(vec![0], &a, false).is_err());
        assert!(go(vec![0], &out, true).unwrap().is_none());
        assert!(!Path::new(&out).exists() && !Path::new(&format!("{out}.part")).exists());
        assert!(scan(&[dir.as_path().join("沒有.wav").to_string_lossy().into_owned()], &AtomicBool::new(false), |_| {}).is_err());
    }
}
