//! Ad networks with their own sign-in: LinkedIn and TikTok (Google, Pinterest and
//! Snapchat would follow the same shape; Meta is in `../meta`, on the Facebook
//! connection). Mirrors soocify-backend's `AdNetworksService` and
//! `AdPlatformProvider`, so the same frontend works against either backend:
//!
//! - `GET    /ads/platforms`                                         list, with setup state
//! - `POST   /ads/platforms/{platform}/connect`                      start OAuth, returns `{url}`
//! - `GET    /ads/connect/{platform}/callback`                       OAuth return (no auth)
//! - `DELETE /ads/platforms/{platform}`                              disconnect
//! - `GET    /ads/platforms/{platform}/accounts`                     ad accounts
//! - `GET    /ads/platforms/{platform}/accounts/{id}/campaigns`      campaigns with results
//! - `GET    /ads/platforms/{platform}/accounts/{id}/locations?q=`   location search
//! - `POST   /ads/platforms/{platform}/campaigns`                    build (paused), optional launch
//! - `POST   /ads/platforms/{platform}/accounts/{id}/campaigns/{cid}/launch|pause`
//! - `PATCH  /ads/platforms/{platform}/accounts/{id}/campaigns/{cid}/budget`
//! - `GET|PATCH /ads/settings`, `GET /ads/actions`                   spend limits and the log
//!
//! Everything is built paused. Launching and raising a budget go through the spend
//! limits; pausing and lowering always may. Every attempt is logged with who made it.

pub mod countries;
pub mod limits;
pub mod repo;
