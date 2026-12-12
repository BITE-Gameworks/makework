# MakeWork node

A computer that stays on and keeps your MakeWork workspaces online: it keeps their history and files, serves them to
members, and carries bigger calls. This folder has everything it runs on (Node.js included); nothing is downloaded
while installing.

## Install

On Linux with systemd (x86_64 or aarch64, glibc 2.28 or newer: Debian 10, Ubuntu 20.04, RHEL 8 and newer):

```sh
sudo ./install.sh --url https://mw.example.com
```

`--url` is where its invite pages are reached (optional). It installs the node as the service `makework-node`, which
runs in the background and starts with the computer, and prints the node's code. In the app, paste it in Workspace
settings > Nodes > Add a node.

On a desktop you can also open `install.sh` from the file manager (Run): it opens a terminal, asks for your password
and its questions there, and shows the code at the end.

- Program: `/opt/makework-node`. Data: `/var/lib/makework-node`, run as the user `makework`.
- Start options: `/etc/makework-node/options`; after a change, `sudo systemctl restart makework-node`.
- `makework-node list` shows what it hosts, `makework-node code` its code, `journalctl -u makework-node -f` its log.
- A node you ran by hand before (`~/.makework-node`) is moved over, so it keeps its code and workspaces.

Open the ports it prints in the firewall, and forward them on the router if it is behind one. Syncing and files need
no open port; without the call ports, calls stay between members.

## Update

Unpack a newer download and run `sudo ./install.sh` in it. The saved options and the data stay.

## Keep the data on another drive

`sudo ./install.sh --data-dir /mnt/disk/makework-node` keeps the node's data in that folder and moves what it has
there. The node runs only while that drive is connected. Updates remember it.

## Uninstall

`sudo ./install.sh --uninstall` removes the service and the program and keeps the data; add `--purge` to delete it too.

## Without installing

`./makework-node start` runs it in this terminal, with its data in `~/.makework-node`. `./makework-node help` lists
the commands.
