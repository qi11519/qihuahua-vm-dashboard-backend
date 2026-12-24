# Qihuahua VM Dashboard: Backend

The API behind a personal dashboard for monitoring and managing a self-hosted server.

## Features

- **Health check:** reports whether the API and its database are available.
- **Admin login:** secure login and logout for a single administrator, with protection against repeated password guesses.
- **Server overview:** live CPU, memory, disk, network, uptime and service status for the logged-in administrator.
- **History:** CPU, memory, disk and network readings for the past 7 days.

## Built with

Node.js, TypeScript, Express and PostgreSQL.
