#!/usr/bin/env bash
# Backs up photos and documents every night at 03:00.
set -euo pipefail

restic backup /tank/photos /tank/documents --tag nightly
restic forget --keep-daily 7 --keep-weekly 5 --keep-monthly 12 --prune
restic check --read-data-subset=2%
