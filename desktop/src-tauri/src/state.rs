use crate::mpv::MpvController;
use atris_proxy::StreamProxyServer;
use atris_sources::SourceManager;
use atris_storage::AtrisStorage;
use atris_sync::LocalSyncServer;
use std::sync::Arc;

pub struct AppState {
    pub storage: Arc<AtrisStorage>,
    pub sources: Arc<SourceManager>,
    pub proxy: StreamProxyServer,
    pub mpv: Arc<MpvController>,
    pub sync_server: tokio::sync::Mutex<Option<LocalSyncServer>>,
}
