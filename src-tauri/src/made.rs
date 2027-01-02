// 最後更新：2027-01-02 13:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：記住一件工作新寫的檔，取消或沒接成就收掉
//! 一件工作新寫出來的檔：取消、沒接成的時候整批收掉，不會每取消一次就多留一份好幾 GB 的檔。
//! 只收這次開著的時候自己剛寫的。原本就在那裡的不會記進來，所以不會刪到別人的檔。
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;

#[derive(Default)]
pub struct Made(Mutex<HashMap<String, Vec<PathBuf>>>);

/// 要寫的這幾個裡面，現在還沒有的。寫之前先問。
pub fn fresh<'a>(outs: impl Iterator<Item = &'a str>) -> Vec<PathBuf> {
    outs.map(PathBuf::from).filter(|p| !p.exists()).collect()
}

impl Made {
    /// 寫好了：記在這件工作底下。
    pub fn note(&self, job: &str, files: Vec<PathBuf>) {
        self.0.lock().entry(job.to_string()).or_default().extend(files);
    }

    /// 工作結束。keep = 用上了，留著；不然收掉，資料夾空了也一起收。
    pub fn settle(&self, job: &str, keep: bool) {
        let files = self.0.lock().remove(job).unwrap_or_default();
        if keep {
            return;
        }
        for f in &files {
            let _ = std::fs::remove_file(f);
        }
        for f in &files {
            drop_empty(f);
        }
    }
}

/// 檔案所在的資料夾如果是空的就收掉；還有東西的話系統不會讓它刪。
pub fn drop_empty(file: &Path) {
    if let Some(dir) = file.parent() {
        let _ = std::fs::remove_dir(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_this_job_wrote_is_cleaned_up() {
        let root = std::env::temp_dir().join(format!("aicut-made-{}", uuid::Uuid::new_v4()));
        let split = root.join("分軌");
        std::fs::create_dir_all(&split).unwrap();
        let path = |p: PathBuf| p.to_string_lossy().into_owned();
        let (old, a, b, kept) = (path(root.join("原本.wav")), path(split.join("a.wav")), path(split.join("b.wav")), path(root.join("c.wav")));
        std::fs::write(&old, "x").unwrap();
        let made = Made::default();
        let new = fresh([old.as_str(), a.as_str(), b.as_str()].into_iter());
        assert_eq!(new, [PathBuf::from(&a), PathBuf::from(&b)]);
        for f in [&a, &b, &kept] {
            std::fs::write(f, "x").unwrap();
        }
        made.note("沒接成", new);
        made.note("接好了", vec![PathBuf::from(&kept)]);
        made.settle("接好了", true);
        made.settle("沒接成", false);
        // 再說一次、沒聽過的工作：什麼都不做
        made.settle("接好了", false);
        made.settle("別的", false);
        assert!(Path::new(&old).exists() && Path::new(&kept).exists());
        assert!(!split.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
