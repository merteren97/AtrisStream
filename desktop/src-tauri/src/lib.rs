mod commands;
mod mpv;
mod mpv_embed;
mod state;
mod updater;
mod webview_hardening;

use atris_proxy::StreamProxyServer;
use atris_sources::SourceManager;
use atris_storage::AtrisStorage;
#[cfg(not(target_os = "ios"))]
use atris_sync::{AddSourceCallback, LocalSyncServer};
use mpv::MpvController;
use state::AppState;
use std::sync::Arc;
use tauri::{Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
            std::fs::create_dir_all(&data_dir)?;

            let db_path = data_dir.join("atrisstream.db");
            let storage = Arc::new(
                AtrisStorage::open(&db_path)
                    .map_err(|e| format!("Failed to open SQLite database: {e}"))?,
            );

            let sources = Arc::new(SourceManager::new(storage.clone()));
            let mpv = Arc::new(MpvController::new());

            #[cfg(not(target_os = "ios"))]
            let (proxy, init_res, sync_server) = {
                let sources_for_sync = Arc::clone(&sources);
                let on_add_source: AddSourceCallback = Arc::new(move |url: String| {
                    let sources = Arc::clone(&sources_for_sync);
                    Box::pin(async move {
                        sources
                            .add_source_from_url(&url)
                            .await
                            .map(|_| ())
                            .map_err(|e| e.to_string())
                    })
                });

                let device_name = std::env::var("COMPUTERNAME")
                    .or_else(|_| std::env::var("HOSTNAME"))
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "AtrisStream".to_string());
                let app_version = app.package_info().version.to_string();

                let (proxy, init_res, sync_res) = tauri::async_runtime::block_on(async {
                    let init_res = sources.initialize().await;
                    let proxy = StreamProxyServer::start().await;
                    let sync_res = LocalSyncServer::start(
                        Arc::clone(&storage),
                        device_name,
                        app_version,
                        Some(on_add_source),
                    )
                    .await;
                    (proxy, init_res, sync_res)
                });
                let sync_server = match sync_res {
                    Ok(server) => Some(server),
                    Err(err) => {
                        eprintln!("Warning: LocalSyncServer failed to start: {err}");
                        None
                    }
                };
                (proxy, init_res, sync_server)
            };

            #[cfg(target_os = "ios")]
            let (proxy, init_res, sync_server) = {
                let (proxy, init_res) = tauri::async_runtime::block_on(async {
                    let init_res = sources.initialize().await;
                    let proxy = StreamProxyServer::start().await;
                    (proxy, init_res)
                });
                (proxy, init_res, None)
            };

            if let Err(err) = init_res {
                eprintln!("Warning: SourceManager initialization failed: {err}");
            }
            let proxy = proxy.map_err(|e| format!("Failed to start local stream proxy: {e}"))?;

            app.manage(AppState {
                storage,
                sources,
                proxy,
                mpv,
                sync_server: tokio::sync::Mutex::new(sync_server),
            });

            if let Some(main_window) = app.get_webview_window("main") {
                webview_hardening::configure_native_webview(&main_window);
            }

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::Focused(_) => {
                if let Some(state) = window.try_state::<AppState>() {
                    state.mpv.on_window_updated(window.scale_factor().ok());
                }
            }
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                if let Some(state) = window.try_state::<AppState>() {
                    state.mpv.on_window_updated(Some(*scale_factor));
                }
            }
            WindowEvent::Destroyed => {
                if let Some(state) = window.try_state::<AppState>() {
                    let _ = state.mpv.stop();
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_sources,
            commands::add_source_from_url,
            commands::set_source_enabled,
            commands::remove_source,
            commands::test_source,
            commands::get_home,
            commands::get_browse_presets,
            commands::browse_media,
            commands::search_source_switch_candidates,
            commands::switch_media_source,
            commands::get_media_source_links,
            commands::get_seasonal_anime,
            commands::get_weekly_anime_schedule,
            commands::add_schedule_anime_to_watchlist,
            commands::link_schedule_anime_candidate,
            commands::search_media,
            commands::get_details,
            commands::get_episodes,
            commands::get_streams,
            commands::search_external_subtitles,
            commands::get_continue_watching,
            commands::get_latest_progress,
            commands::get_all_progress,
            commands::save_watch_progress,
            commands::mark_watch_progress_completed,
            commands::set_episode_completed,
            commands::delete_watch_progress,
            commands::remove_from_continue_watching,
            commands::get_watchlist,
            commands::is_saved_to_watchlist,
            commands::toggle_watchlist,
            commands::refresh_watchlist_episodes,
            commands::get_preferences,
            commands::save_preferences,
            commands::get_player_capabilities,
            commands::proxy_ensure_alive,
            commands::register_proxy_stream,
            commands::register_proxy_subtitle,
            commands::register_inline_subtitle,
            commands::fetch_subtitle_vtt,
            commands::convert_inline_subtitle_vtt,
            commands::mpv_load,
            commands::mpv_set_viewport,
            commands::mpv_set_paused,
            commands::mpv_seek,
            commands::mpv_set_volume,
            commands::mpv_set_speed,
            commands::mpv_select_subtitle,
            commands::mpv_select_audio,
            commands::mpv_add_subtitle,
            commands::mpv_set_sub_delay,
            commands::mpv_set_audio_delay,
            commands::mpv_update_subtitle_appearance,
            commands::set_orientation_mode,
            commands::set_app_theme_icon,
            commands::set_system_volume,
            commands::get_system_volume,
            commands::mpv_stop,
            commands::mpv_get_state,
            commands::discover_tv_devices,
            commands::pair_tv_device,
            commands::get_paired_devices,
            commands::remove_paired_device,
            commands::sync_with_tv,
            commands::send_source_url_to_tv,
            commands::cloud_sync_status,
            commands::cloud_sign_up,
            commands::cloud_sign_in,
            commands::cloud_sign_out,
            commands::cloud_sync_now,
            commands::cloud_approve_device_code,
            commands::get_sync_server_info,
            commands::start_sync_server,
            commands::stop_sync_server,
            commands::regenerate_sync_pin,
            commands::sync_all_paired_devices,
            commands::export_backup_json,
            commands::import_backup_json,
            commands::check_for_updates,
            commands::download_and_install_update,
            commands::push_update_to_tv,
            commands::get_source_repositories,
            commands::add_source_repository,
            commands::refresh_source_repository,
            commands::refresh_all_source_repositories,
            commands::remove_source_repository,
            commands::install_source_from_repo,
            commands::update_source_from_repo,
            commands::update_all_sources_from_repo,
            commands::open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AtrisStream Desktop");
}
