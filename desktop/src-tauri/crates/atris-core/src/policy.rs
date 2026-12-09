use crate::models::{Episode, WatchProgress, WatchlistItem};
use std::cmp::Reverse;

/// Policy constants and completion heuristics for watch progress and Continue Watching.
pub struct WatchProgressPolicy;

impl WatchProgressPolicy {
    pub const MIN_RESUME_POSITION_MS: i64 = 10_000;

    /// Determines if playback should be considered completed using the 3-tier
    /// duration-aware credits heuristic matching Android's `UserModels.kt`.
    pub fn is_playback_completed(position_ms: i64, duration_ms: i64, is_ended: bool) -> bool {
        if is_ended {
            return true;
        }
        if duration_ms <= 0 || position_ms <= 0 {
            return false;
        }
        let fraction = (position_ms as f32) / (duration_ms as f32);
        let remaining_ms = (duration_ms - position_ms).max(0);
        if duration_ms < 30 * 60_000 {
            fraction >= 0.88 || (remaining_ms <= 150_000 && fraction >= 0.80)
        } else if duration_ms < 75 * 60_000 {
            fraction >= 0.90 || (remaining_ms <= 600_000 && fraction >= 0.80)
        } else {
            fraction >= 0.92 || (remaining_ms <= 720_000 && fraction >= 0.85)
        }
    }

    pub fn build_watch_key(
        source_id: &str,
        media_id: &str,
        season_number: Option<i32>,
        episode_number: Option<i32>,
    ) -> String {
        match (season_number, episode_number) {
            (Some(s), Some(e)) => format!("{source_id}:{media_id}:s{s}:e{e}"),
            _ => format!("{source_id}:{media_id}"),
        }
    }

    /// Resolves the best progress entry for a media item:
    /// 1) Most recently updated incomplete episode (`!is_completed && position_ms >= MIN_RESUME_POSITION_MS`)
    /// 2) Highest completed `(season_number, episode_number)` (ignoring Season 0 specials if normal seasons exist)
    /// 3) Fallback to most recently updated entry if only short (<10s) incomplete rows exist.
    pub fn resolve_resume_or_highest_completed(
        progress_list: &[WatchProgress],
    ) -> Option<WatchProgress> {
        if let Some(in_progress) = progress_list
            .iter()
            .filter(|p| !p.is_completed && p.position_ms >= Self::MIN_RESUME_POSITION_MS)
            .max_by_key(|p| {
                (
                    p.updated_at,
                    p.season_number.unwrap_or(1),
                    p.episode_number.unwrap_or(0),
                )
            })
        {
            return Some(in_progress.clone());
        }

        let has_normal_completed = progress_list
            .iter()
            .any(|p| p.is_completed && p.season_number.unwrap_or(1) > 0);

        if let Some(highest_completed) = progress_list
            .iter()
            .filter(|p| p.is_completed && (!has_normal_completed || p.season_number.unwrap_or(1) > 0))
            .max_by_key(|p| {
                (
                    p.season_number.unwrap_or(1),
                    p.episode_number.unwrap_or(0),
                    p.updated_at,
                )
            })
        {
            return Some(highest_completed.clone());
        }

        progress_list.iter().max_by_key(|p| p.updated_at).cloned()
    }
}

/// Policy for tracking newly released episodes on saved Watchlist series/anime.
pub struct WatchlistTrackingPolicy;

impl WatchlistTrackingPolicy {
    pub fn normalize_released_episodes(episodes: &[Episode]) -> Vec<(i32, i32)> {
        let mut pairs: Vec<(i32, i32)> = episodes
            .iter()
            .filter(|ep| ep.is_released && ep.season_number > 0)
            .map(|ep| (ep.season_number, ep.episode_number))
            .collect();
        pairs.sort_unstable();
        pairs.dedup();
        pairs
    }

    pub fn highest_completed_episode(progress_list: &[WatchProgress]) -> Option<(i32, i32)> {
        progress_list
            .iter()
            .filter(|p| p.is_completed)
            .filter_map(|p| {
                let ep = p.episode_number?;
                let season = p.season_number.unwrap_or(1);
                if season > 0 {
                    Some((season, ep))
                } else {
                    None
                }
            })
            .max()
    }

    pub fn find_next_released_after(
        released: &[(i32, i32)],
        anchor: (i32, i32),
    ) -> (Option<(i32, i32)>, i32) {
        let mut next_ep: Option<(i32, i32)> = None;
        let mut ahead_count = 0_i32;
        for &pair in released {
            if pair > anchor {
                ahead_count += 1;
                if next_ep.is_none_or(|cur| pair < cur) {
                    next_ep = Some(pair);
                }
            }
        }
        (next_ep, ahead_count)
    }

    pub fn evaluate_watchlist_from_cached_pairs(
        item: &WatchlistItem,
        released_pairs: &[(i32, i32)],
        progress_list: &[WatchProgress],
        now_ms: i64,
    ) -> WatchlistItem {
        let mut updated = item.clone();
        updated.last_checked_at = now_ms;

        let mut released: Vec<(i32, i32)> = released_pairs
            .iter()
            .copied()
            .filter(|(s, _)| *s > 0)
            .collect();
        released.sort_unstable();
        released.dedup();

        // Recompute last_watched from highest completed progress
        let last_watched = if let Some((ws, we)) = Self::highest_completed_episode(progress_list) {
            updated.last_watched_season = Some(ws);
            updated.last_watched_episode = Some(we);
            Some((ws, we))
        } else if !progress_list.is_empty() {
            updated.last_watched_season = None;
            updated.last_watched_episode = None;
            None
        } else {
            match updated.last_watched_episode {
                Some(we) => {
                    let ws = updated.last_watched_season.unwrap_or(1);
                    if ws > 0 {
                        Some((ws, we))
                    } else {
                        updated.last_watched_season = None;
                        updated.last_watched_episode = None;
                        None
                    }
                }
                None => None,
            }
        };

        if released.is_empty() {
            updated.known_episode_count = 0;
            updated.latest_episode_count = 0;
            updated.has_new_episode = false;
            updated.unwatched_ahead_count = 0;
            return updated;
        }

        let total = released.len() as i32;

        match last_watched {
            // Case A: User has watched at least one episode -> anchor-forward next episode
            Some((ws, we)) => {
                let (next_ep, ahead_count) = Self::find_next_released_after(&released, (ws, we));
                if let Some((ns, ne)) = next_ep {
                    updated.has_new_episode = true;
                    updated.latest_available_season = Some(ns);
                    updated.latest_available_episode = Some(ne);
                    updated.unwatched_ahead_count = ahead_count;
                } else {
                    updated.has_new_episode = false;
                    updated.latest_available_season = Some(ws);
                    updated.latest_available_episode = Some(we);
                    updated.unwatched_ahead_count = 0;
                }
                updated.latest_episode_count = total;
                updated.known_episode_count = total;
            }
            // Case B: Unstarted show -> only flag if previously checked with 0 episodes and premiere just aired
            None => {
                let premiere_just_aired = item.last_checked_at > 0 && item.known_episode_count == 0;
                if premiere_just_aired {
                    updated.has_new_episode = true;
                    updated.latest_available_season = Some(released[0].0);
                    updated.latest_available_episode = Some(released[0].1);
                    updated.unwatched_ahead_count = total;
                } else {
                    updated.has_new_episode = false;
                    updated.latest_available_season = None;
                    updated.latest_available_episode = None;
                    updated.unwatched_ahead_count = 0;
                }
                updated.known_episode_count = total;
                updated.latest_episode_count = total;
            }
        }

        updated
    }

    pub fn evaluate_watchlist_update(
        item: &WatchlistItem,
        released_episodes: &[Episode],
        progress_list: &[WatchProgress],
        now_ms: i64,
    ) -> WatchlistItem {
        let released = Self::normalize_released_episodes(released_episodes);
        Self::evaluate_watchlist_from_cached_pairs(item, &released, progress_list, now_ms)
    }

    pub fn on_episode_marked_completed(
        item: &WatchlistItem,
        season: Option<i32>,
        episode: Option<i32>,
        released_count: Option<i32>,
        now_ms: i64,
    ) -> WatchlistItem {
        Self::on_episode_marked_completed_with_episodes(
            item,
            season,
            episode,
            released_count,
            None,
            &[],
            now_ms,
        )
    }

    pub fn on_episode_marked_completed_with_episodes(
        item: &WatchlistItem,
        season: Option<i32>,
        episode: Option<i32>,
        released_count: Option<i32>,
        cached_released: Option<&[(i32, i32)]>,
        progress_list: &[WatchProgress],
        now_ms: i64,
    ) -> WatchlistItem {
        let mut updated = item.clone();

        if let Some(ep) = episode {
            let s = season.unwrap_or(1);
            if s > 0 {
                let cur = (
                    updated.last_watched_season.unwrap_or(0),
                    updated.last_watched_episode.unwrap_or(0),
                );
                if (s, ep) >= cur {
                    updated.last_watched_season = Some(s);
                    updated.last_watched_episode = Some(ep);
                }
            }
        }

        if let Some(pairs) = cached_released.filter(|p| !p.is_empty()) {
            return Self::evaluate_watchlist_from_cached_pairs(
                &updated,
                pairs,
                progress_list,
                now_ms,
            );
        }

        if let Some(rc) = released_count {
            updated.known_episode_count = updated.known_episode_count.max(rc);
            updated.latest_episode_count = updated.latest_episode_count.max(rc);
        }

        if updated.has_new_episode {
            let completed_latest = match (
                updated.latest_available_season,
                updated.latest_available_episode,
                season,
                episode,
            ) {
                (Some(ls), Some(le), Some(s), Some(e)) => (s, e) >= (ls, le),
                (Some(ls), Some(le), None, Some(e)) => (1, e) >= (ls, le),
                (None, Some(le), _, Some(e)) => e >= le,
                (_, None, _, _) => true,
                _ => false,
            };
            if completed_latest {
                updated.has_new_episode = false;
                updated.unwatched_ahead_count = 0;
                updated.known_episode_count =
                    updated.known_episode_count.max(updated.latest_episode_count);
            }
        }

        updated.last_checked_at = updated.last_checked_at.max(now_ms);
        updated
    }

    pub fn on_episode_unmarked(
        item: &WatchlistItem,
        remaining_progress: &[WatchProgress],
        now_ms: i64,
    ) -> WatchlistItem {
        Self::on_episode_unmarked_with_episodes(item, remaining_progress, None, now_ms)
    }

    pub fn on_episode_unmarked_with_episodes(
        item: &WatchlistItem,
        remaining_progress: &[WatchProgress],
        cached_released: Option<&[(i32, i32)]>,
        now_ms: i64,
    ) -> WatchlistItem {
        let mut updated = item.clone();

        if let Some((ws, we)) = Self::highest_completed_episode(remaining_progress) {
            updated.last_watched_season = Some(ws);
            updated.last_watched_episode = Some(we);
        } else {
            updated.last_watched_season = None;
            updated.last_watched_episode = None;
        }

        if let Some(pairs) = cached_released.filter(|p| !p.is_empty()) {
            return Self::evaluate_watchlist_from_cached_pairs(
                &updated,
                pairs,
                remaining_progress,
                now_ms,
            );
        }

        if let Some(latest_ep) = updated.latest_available_episode {
            let latest_key = (updated.latest_available_season.unwrap_or(1), latest_ep);
            let watched_ge_latest = match (updated.last_watched_season, updated.last_watched_episode) {
                (Some(s), Some(e)) => (s, e) >= latest_key,
                (None, Some(e)) => (1, e) >= latest_key,
                _ => false,
            };
            updated.has_new_episode =
                updated.latest_episode_count > updated.known_episode_count && !watched_ge_latest;
        } else {
            updated.has_new_episode = false;
            updated.unwatched_ahead_count = 0;
        }

        updated.last_checked_at = updated.last_checked_at.max(now_ms);
        updated
    }

    pub fn sort_watchlist_with_priority(items: &[WatchlistItem]) -> Vec<WatchlistItem> {
        let mut sorted = items.to_vec();
        sorted.sort_by(|a, b| {
            (!a.has_new_episode, Reverse(a.added_at))
                .cmp(&(!b.has_new_episode, Reverse(b.added_at)))
        });
        sorted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ended_always_completed() {
        assert!(WatchProgressPolicy::is_playback_completed(1_000, 100_000, true));
        assert!(WatchProgressPolicy::is_playback_completed(0, 0, true));
    }

    #[test]
    fn invalid_or_zero_duration_not_completed() {
        assert!(!WatchProgressPolicy::is_playback_completed(10_000, 0, false));
        assert!(!WatchProgressPolicy::is_playback_completed(0, 100_000, false));
    }

    #[test]
    fn short_episode_tier_under_30_min() {
        let dur = 24 * 60_000; // 24m anime
        // 88% -> completed
        assert!(WatchProgressPolicy::is_playback_completed((dur as f64 * 0.88) as i64 + 1, dur, false));
        // 2m remaining (<= 150s) and >= 80% -> completed
        assert!(WatchProgressPolicy::is_playback_completed(dur - 120_000, dur, false));
        // 50% -> not completed
        assert!(!WatchProgressPolicy::is_playback_completed(dur / 2, dur, false));
    }

    #[test]
    fn medium_episode_tier_30_to_75_min() {
        let dur = 45 * 60_000; // 45m drama
        // 90% -> completed
        assert!(WatchProgressPolicy::is_playback_completed((dur as f64 * 0.90) as i64 + 1, dur, false));
        // 8m remaining (<= 600s) and >= 80% -> completed
        assert!(WatchProgressPolicy::is_playback_completed(dur - 480_000, dur, false));
        // 75% -> not completed
        assert!(!WatchProgressPolicy::is_playback_completed((dur as f64 * 0.75) as i64, dur, false));
    }

    #[test]
    fn long_movie_tier_75_plus_min() {
        let dur = 120 * 60_000; // 2h movie
        // 92% -> completed
        assert!(WatchProgressPolicy::is_playback_completed((dur as f64 * 0.92) as i64 + 1, dur, false));
        // 10m remaining (<= 720s) and >= 85% -> completed
        assert!(WatchProgressPolicy::is_playback_completed(dur - 600_000, dur, false));
        // 82% -> not completed
        assert!(!WatchProgressPolicy::is_playback_completed((dur as f64 * 0.82) as i64, dur, false));
    }

    #[test]
    fn watch_key_formatting() {
        assert_eq!(
            WatchProgressPolicy::build_watch_key("src", "550", None, None),
            "src:550"
        );
        assert_eq!(
            WatchProgressPolicy::build_watch_key("src", "1399", Some(1), Some(3)),
            "src:1399:s1:e3"
        );
    }

    fn make_ep(s: i32, e: i32, is_released: bool) -> Episode {
        Episode {
            id: format!("s{s}e{e}"),
            season_number: s,
            episode_number: e,
            title: format!("Ep {e}"),
            overview: None,
            thumbnail_url: None,
            runtime_minutes: None,
            is_released,
        }
    }

    fn make_watchlist(known: i32) -> WatchlistItem {
        WatchlistItem {
            media_id: "solo-leveling".into(),
            source_id: "builtin_reanime".into(),
            r#type: crate::models::MediaType::ANIME,
            title: "Solo Leveling".into(),
            poster_url: None,
            year: Some(2024),
            rating: Some(8.7),
            added_at: 1000,
            last_watched_season: None,
            last_watched_episode: None,
            known_episode_count: known,
            latest_available_season: None,
            latest_available_episode: None,
            latest_episode_count: 0,
            has_new_episode: false,
            unwatched_ahead_count: 0,
            last_checked_at: 0,
            canonical_id: None,
            external_ids: None,
            next_airing_at: None,
            next_airing_episode: None,
        }
    }

    fn make_progress(s: Option<i32>, e: Option<i32>, pos: i64, updated_at: i64, completed: bool) -> WatchProgress {
        WatchProgress {
            media_id: "show-1".into(),
            source_id: "builtin_movy_sx".into(),
            r#type: crate::models::MediaType::TV,
            title: "Show".into(),
            poster_url: None,
            season_number: s,
            episode_number: e,
            position_ms: pos,
            duration_ms: 2_700_000,
            updated_at,
            is_completed: completed,
            canonical_id: None,
        }
    }

    #[test]
    fn watchlist_policy_initializes_without_false_positive_and_ignores_unreleased() {
        let item = make_watchlist(0);
        let eps = vec![
            make_ep(1, 1, true),
            make_ep(1, 2, true),
            make_ep(1, 3, false),
        ];
        let updated = WatchlistTrackingPolicy::evaluate_watchlist_update(&item, &eps, &[], 5000);
        assert_eq!(updated.known_episode_count, 2);
        assert_eq!(updated.latest_available_episode, None);
        assert_eq!(updated.latest_episode_count, 2);
        assert_eq!(updated.unwatched_ahead_count, 0);
        assert!(!updated.has_new_episode);
    }

    #[test]
    fn watchlist_policy_flags_new_episode_and_clears_on_completion() {
        let mut item = make_watchlist(2);
        item.last_watched_season = Some(1);
        item.last_watched_episode = Some(2);

        let eps = vec![make_ep(1, 1, true), make_ep(1, 2, true), make_ep(1, 3, true)];
        let flagged = WatchlistTrackingPolicy::evaluate_watchlist_update(&item, &eps, &[], 6000);
        assert!(flagged.has_new_episode);
        assert_eq!(flagged.latest_available_season, Some(1));
        assert_eq!(flagged.latest_available_episode, Some(3));
        assert_eq!(flagged.latest_episode_count, 3);

        let cleared = WatchlistTrackingPolicy::on_episode_marked_completed(
            &flagged,
            Some(1),
            Some(3),
            Some(3),
            7000,
        );
        assert!(!cleared.has_new_episode);
        assert_eq!(cleared.last_watched_episode, Some(3));
        assert_eq!(cleared.known_episode_count, 3);
    }

    #[test]
    fn watchlist_policy_sorts_new_episodes_first() {
        let a = make_watchlist(2);
        let mut b = make_watchlist(2);
        b.media_id = "frieren".into();
        b.added_at = 500;
        b.has_new_episode = true;

        let sorted = WatchlistTrackingPolicy::sort_watchlist_with_priority(&[a, b]);
        assert_eq!(sorted[0].media_id, "frieren");
        assert_eq!(sorted[1].media_id, "solo-leveling");
    }

    #[test]
    fn percy_jackson_anchor_forward_and_step_by_step_completion_and_unmark() {
        let item = make_watchlist(0);
        // S1-S2 skipped, S3 E1-E4 watched, S3 E5 & E6 aired, E7-E8 unaired
        let eps = vec![
            make_ep(0, 1, true), // Season 0 special must be ignored
            make_ep(3, 1, true),
            make_ep(3, 2, true),
            make_ep(3, 3, true),
            make_ep(3, 4, true),
            make_ep(3, 5, true),
            make_ep(3, 6, true),
            make_ep(3, 7, false),
            make_ep(3, 8, false),
        ];
        let mut progress = vec![
            make_progress(Some(3), Some(1), 2_500_000, 1000, true),
            make_progress(Some(3), Some(2), 2_500_000, 2000, true),
            make_progress(Some(3), Some(3), 2_500_000, 3000, true),
            make_progress(Some(3), Some(4), 2_500_000, 4000, true),
        ];

        let pairs = WatchlistTrackingPolicy::normalize_released_episodes(&eps);
        assert_eq!(pairs, vec![(3, 1), (3, 2), (3, 3), (3, 4), (3, 5), (3, 6)]);

        let flagged = WatchlistTrackingPolicy::evaluate_watchlist_update(&item, &eps, &progress, 5000);
        assert!(flagged.has_new_episode);
        assert_eq!(flagged.last_watched_season, Some(3));
        assert_eq!(flagged.last_watched_episode, Some(4));
        assert_eq!(flagged.latest_available_season, Some(3));
        assert_eq!(flagged.latest_available_episode, Some(5));
        assert_eq!(flagged.unwatched_ahead_count, 2);

        // Completing S3 E5 immediately advances to (3, 6), unwatched_ahead_count = 1
        progress.push(make_progress(Some(3), Some(5), 2_500_000, 6000, true));
        let after_e5 = WatchlistTrackingPolicy::on_episode_marked_completed_with_episodes(
            &flagged,
            Some(3),
            Some(5),
            None,
            Some(&pairs),
            &progress,
            6000,
        );
        assert!(after_e5.has_new_episode);
        assert_eq!(after_e5.last_watched_season, Some(3));
        assert_eq!(after_e5.last_watched_episode, Some(5));
        assert_eq!(after_e5.latest_available_season, Some(3));
        assert_eq!(after_e5.latest_available_episode, Some(6));
        assert_eq!(after_e5.unwatched_ahead_count, 1);

        // Completing S3 E6 clears has_new_episode = false, unwatched_ahead_count = 0
        progress.push(make_progress(Some(3), Some(6), 2_500_000, 7000, true));
        let after_e6 = WatchlistTrackingPolicy::on_episode_marked_completed_with_episodes(
            &after_e5,
            Some(3),
            Some(6),
            None,
            Some(&pairs),
            &progress,
            7000,
        );
        assert!(!after_e6.has_new_episode);
        assert_eq!(after_e6.last_watched_season, Some(3));
        assert_eq!(after_e6.last_watched_episode, Some(6));
        assert_eq!(after_e6.unwatched_ahead_count, 0);

        // Unmarking S3 E6, S3 E5, S3 E4 restores last_watched = (3, 3), latest_available = (3, 4)
        progress.truncate(3); // S3 E1..E3 remain
        let after_unmark = WatchlistTrackingPolicy::on_episode_unmarked_with_episodes(
            &after_e6,
            &progress,
            Some(&pairs),
            8000,
        );
        assert!(after_unmark.has_new_episode);
        assert_eq!(after_unmark.last_watched_season, Some(3));
        assert_eq!(after_unmark.last_watched_episode, Some(3));
        assert_eq!(after_unmark.latest_available_season, Some(3));
        assert_eq!(after_unmark.latest_available_episode, Some(4));
        assert_eq!(after_unmark.unwatched_ahead_count, 3);
    }

    #[test]
    fn season_rollover_selects_next_season_episode_one() {
        let item = make_watchlist(0);
        let eps = vec![
            make_ep(3, 8, true),
            make_ep(4, 1, true),
            make_ep(4, 2, true),
        ];
        let progress = vec![make_progress(Some(3), Some(8), 2_500_000, 1000, true)];
        let updated = WatchlistTrackingPolicy::evaluate_watchlist_update(&item, &eps, &progress, 5000);
        assert!(updated.has_new_episode);
        assert_eq!(updated.latest_available_season, Some(4));
        assert_eq!(updated.latest_available_episode, Some(1));
        assert_eq!(updated.unwatched_ahead_count, 2);
    }

    #[test]
    fn unstarted_already_airing_show_does_not_false_flag_and_premiere_does_flag() {
        // INVINCIBLE scenario: 0 watched, 32 released -> has_new_episode = false
        let item = make_watchlist(0);
        let eps: Vec<Episode> = (1..=32).map(|e| make_ep(1, e, true)).collect();
        let updated = WatchlistTrackingPolicy::evaluate_watchlist_update(&item, &eps, &[], 5000);
        assert!(!updated.has_new_episode);
        assert_eq!(updated.latest_available_season, None);
        assert_eq!(updated.latest_available_episode, None);
        assert_eq!(updated.unwatched_ahead_count, 0);
        assert_eq!(updated.known_episode_count, 32);

        // Upcoming premiere scenario: previously checked with 0 released, now S1 E1 aired
        let mut upcoming = make_watchlist(0);
        upcoming.last_checked_at = 4000;
        let updated_premiere = WatchlistTrackingPolicy::evaluate_watchlist_update(
            &upcoming,
            &[make_ep(1, 1, true)],
            &[],
            5000,
        );
        assert!(updated_premiere.has_new_episode);
        assert_eq!(updated_premiere.latest_available_season, Some(1));
        assert_eq!(updated_premiere.latest_available_episode, Some(1));
        assert_eq!(updated_premiere.unwatched_ahead_count, 1);
    }

    #[test]
    fn resolve_resume_or_highest_completed_avoids_rewatch_regression() {
        // Watched S3 E4 completed at t=1000, then re-watched S1 E1 completed at t=9000
        let s3e4 = make_progress(Some(3), Some(4), 2_500_000, 1000, true);
        let s1e1 = make_progress(Some(1), Some(1), 2_500_000, 9000, true);
        let special = make_progress(Some(0), Some(1), 2_500_000, 9500, true);
        let resolved = WatchProgressPolicy::resolve_resume_or_highest_completed(&[s3e4, s1e1.clone(), special])
            .unwrap();
        assert_eq!(resolved.season_number, Some(3));
        assert_eq!(resolved.episode_number, Some(4));

        // If an incomplete episode >= 10s exists, it takes priority
        let s2e2_in_progress = make_progress(Some(2), Some(2), 300_000, 9900, false);
        let resolved_ip = WatchProgressPolicy::resolve_resume_or_highest_completed(&[
            make_progress(Some(3), Some(4), 2_500_000, 1000, true),
            s1e1,
            s2e2_in_progress,
        ])
        .unwrap();
        assert_eq!(resolved_ip.season_number, Some(2));
        assert_eq!(resolved_ip.episode_number, Some(2));
    }
}
