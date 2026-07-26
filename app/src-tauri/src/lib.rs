// The Rust core is intentionally thin for v1 — the frontend talks to the
// backend directly over HTTPS/WSS. This is where OS keychain storage and
// client-side crypto (E2EE, ADR phase 4) will live later.

/// Sets (or clears, on `count == 0`) the unread-count badge on the taskbar
/// (Windows/Linux) or dock (macOS) icon, so unread messages stay visible
/// while the window is minimized. Best-effort: not every desktop
/// environment supports this, so failures are swallowed rather than
/// surfaced to the caller.
#[tauri::command]
fn set_unread_badge(window: tauri::WebviewWindow, count: u32) {
    #[cfg(target_os = "windows")]
    {
        let icon = if count == 0 {
            None
        } else {
            Some(windows_badge::render(count))
        };
        let _ = window.set_overlay_icon(icon);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window.set_badge_count(if count == 0 { None } else { Some(count as i64) });
    }
}

/// Windows has no built-in numeric taskbar badge (`set_badge_count` is
/// macOS/Linux-only) — apps instead overlay a small icon on the taskbar
/// button via `set_overlay_icon`, so the count has to be rasterized by hand.
#[cfg(target_os = "windows")]
mod windows_badge {
    use tauri::image::Image;

    const SIZE: u32 = 32;
    /// Small pixel font, 3 columns x 5 rows, `1` = filled.
    fn glyph(c: char) -> [[u8; 3]; 5] {
        match c {
            '0' => [[1, 1, 1], [1, 0, 1], [1, 0, 1], [1, 0, 1], [1, 1, 1]],
            '1' => [[0, 1, 0], [1, 1, 0], [0, 1, 0], [0, 1, 0], [1, 1, 1]],
            '2' => [[1, 1, 1], [0, 0, 1], [1, 1, 1], [1, 0, 0], [1, 1, 1]],
            '3' => [[1, 1, 1], [0, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
            '4' => [[1, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [0, 0, 1]],
            '5' => [[1, 1, 1], [1, 0, 0], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
            '6' => [[1, 1, 1], [1, 0, 0], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
            '7' => [[1, 1, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]],
            '8' => [[1, 1, 1], [1, 0, 1], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
            '9' => [[1, 1, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
            '+' => [[0, 0, 0], [0, 1, 0], [1, 1, 1], [0, 1, 0], [0, 0, 0]],
            _ => [[0, 0, 0]; 5],
        }
    }

    /// Renders a small red circle with a white count (capped at "9+") as a
    /// 32x32 RGBA image suitable for `WebviewWindow::set_overlay_icon`.
    pub fn render(count: u32) -> Image<'static> {
        let label: Vec<char> = if count > 9 {
            vec!['9', '+']
        } else {
            vec![char::from_digit(count, 10).unwrap_or('0')]
        };

        let scale: i64 = if label.len() == 1 { 4 } else { 3 };
        let gap: i64 = if label.len() == 1 { 0 } else { 2 };
        let glyph_w = 3 * scale;
        let glyph_h = 5 * scale;
        let total_w = glyph_w * label.len() as i64 + gap * (label.len() as i64 - 1).max(0);
        let start_x = (SIZE as i64 - total_w) / 2;
        let start_y = (SIZE as i64 - glyph_h) / 2;

        let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];

        // Red circle, anti-aliased on the outer edge.
        let center = SIZE as f64 / 2.0;
        let radius = SIZE as f64 / 2.0 - 1.0;
        for y in 0..SIZE {
            for x in 0..SIZE {
                let dx = x as f64 + 0.5 - center;
                let dy = y as f64 + 0.5 - center;
                let dist = (dx * dx + dy * dy).sqrt();
                if dist > radius + 1.0 {
                    continue;
                }
                let alpha = (((radius + 1.0 - dist).clamp(0.0, 1.0)) * 255.0) as u8;
                let idx = ((y * SIZE + x) * 4) as usize;
                rgba[idx] = 235;
                rgba[idx + 1] = 59;
                rgba[idx + 2] = 59;
                rgba[idx + 3] = alpha;
            }
        }

        // White glyph(s) on top.
        for (i, ch) in label.iter().enumerate() {
            let gx0 = start_x + i as i64 * (glyph_w + gap);
            for (row, cells) in glyph(*ch).iter().enumerate() {
                for (col, &on) in cells.iter().enumerate() {
                    if on == 0 {
                        continue;
                    }
                    let px0 = gx0 + col as i64 * scale;
                    let py0 = start_y + row as i64 * scale;
                    for py in py0..py0 + scale {
                        for px in px0..px0 + scale {
                            if px < 0 || py < 0 || px >= SIZE as i64 || py >= SIZE as i64 {
                                continue;
                            }
                            let idx = ((py as u32 * SIZE + px as u32) * 4) as usize;
                            rgba[idx] = 255;
                            rgba[idx + 1] = 255;
                            rgba[idx + 2] = 255;
                            rgba[idx + 3] = 255;
                        }
                    }
                }
            }
        }

        Image::new_owned(rgba, SIZE, SIZE)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![set_unread_badge])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
