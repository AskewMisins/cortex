# What changed

## 1.1, 30 December 2026

- **Report a problem**, at the bottom of Settings: shows what went wrong, without anything private in it. You read it and copy it yourself, nothing is sent.
- The version in Settings opens this page on GitHub, so you can see if there's a new one.
- **Security:** the server's data folder can only be read by its own user. Before, other users on the same computer could read it.
- **Security:** a login that isn't used for a year ends on the server too. Before, it never ended there.
- **Update both:** the app, and the server with `git pull` and `docker compose up -d --build`.

## 1.0, 30 December 2026

- First public version, for Navidrome, other Subsonic servers and Jellyfin.
- Made safer before it came here: only pictures and sound get through, wrong passwords are limited, and nobody can end up in somebody else's profile.
