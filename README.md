# Qihuahua VM Dashboard: Backend

The API behind a personal dashboard for monitoring and managing a self-hosted server.

## Features

- **Health check:** reports whether the API and its database are available.
- **Admin login:** secure login and logout for a single administrator, with protection against repeated password guesses.
- **Server overview:** live CPU, memory, disk, network, uptime and service status.
- **History:** CPU, memory, disk and network readings for the past 7 days.
- **Game servers:** status, players online, CPU, memory and history for each game server.
- **Game server controls:** the administrator can start, stop and restart a game server and see its game ID. The world is backed up before every stop, and each action is recorded for 14 days.
- **One game server at a time:** starting a game server while another is on needs an extra confirmation. The other one is backed up and stopped first.
- **Game updates:** the administrator sees when a new version of a game server is out and can install it. The world is backed up first, and the old version comes back by itself if the new one does not load.
- **Restart and downtime history:** when the server, website, backend and game server were down over the past 90 days, and why when known, for the administrator. It also notices when a game server is on but nobody can join.
- **Game server downtime:** anyone can see when a game server was down over the past 30 days, and whether it was planned maintenance or the daily restart. They can also see when its world was last backed up.
- **Service details:** memory, file cache and CPU of each service, and how a game server's memory grew since it started, for the administrator.
- **Database details:** size, connections, tables and last backup of the dashboard's own database, for the administrator.
- **Docker details:** status, restarts, memory and CPU of each container, read-only and for the administrator.
- **VM reboot:** the administrator can reboot the server. The world is backed up and the game stopped first.
- **Maintenance notice:** shows when software updates are planned or running for the game servers.
- **Announcements:** the administrator can post one short message that every visitor sees, until a chosen time or until it is removed.
- **Visitor access:** anyone can see the server overview, history and game servers. Everything else needs the admin login.
- **Backup status and monthly traffic:** when each backup last succeeded and how much of the hosting plan's traffic is used, for the administrator.
- **World backups:** the administrator can see when each game world backup was made and restore one. The current world is backed up first, and comes back by itself if the restored one does not load.
- **Deployments:** progress and recent results of the frontend's and backend's releases, for the administrator.
- **Live logs:** a read-only feed of the backend's messages and of each game server's log, for the administrator.

## Built with

Node.js, TypeScript, Express and PostgreSQL.
