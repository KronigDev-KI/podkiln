# Updates and backups

## Updating by hand

```bash
./scripts/update.sh
```

The script fetches the newest version of the branch, builds it and waits until Podkiln answers. If the build fails, the old version keeps running. What is new is written in the [changelog](../../CHANGELOG.md).

## What happens during an update

- Podkiln is away for a few seconds. Requests through app addresses that are being answered at that moment are cut off.
- Running pods keep running, and Podkiln takes them over again.
- Downloads continue where they were.
- The database is brought up to date at the start. An older version may not be able to read it afterwards, so make a [backup](#backups) before large steps.
- Templates and pods stay as they are.

## Automatic updates

With a runner from GitHub on your server, Podkiln updates itself after every push to `main`, once all tests have passed. The runner only opens connections to the outside, so your server needs no open port. This is meant for your own fork, because whoever may push to `main` decides what runs on your server.

1. **Create an account for the runner.** It must not be allowed to use Docker, because Docker access equals root:

   ```bash
   sudo useradd --system --create-home --home-dir /opt/actions-runner --shell /usr/sbin/nologin gh-runner
   ```

2. **Allow it exactly one command.** Replace `podkiln` with the account that owns the installation, and the path with yours:

   ```bash
   sudo tee /usr/local/bin/podkiln-update > /dev/null <<'EOF'
   #!/bin/sh
   exec runuser -u podkiln -- env HOME=/home/podkiln /home/podkiln/podkiln/scripts/update.sh
   EOF
   sudo chmod 755 /usr/local/bin/podkiln-update
   echo 'gh-runner ALL=(root) NOPASSWD: /usr/local/bin/podkiln-update ""' | sudo tee /etc/sudoers.d/podkiln-update
   sudo chmod 440 /etc/sudoers.d/podkiln-update && sudo visudo -c
   ```

3. **Install the runner.** GitHub shows the commands under **Settings → Actions → Runners → New self-hosted runner**. Run them as `gh-runner` in `/opt/actions-runner`, give the runner the label `podkiln`, and install it as a service with `sudo ./svc.sh install gh-runner && sudo ./svc.sh start`.

4. **Let it refuse everything else.** The runner calls this script before every job and stops when it fails. Replace `<owner>` with your account on GitHub:

   ```bash
   sudo tee /usr/local/bin/podkiln-runner-guard.sh > /dev/null <<'EOF'
   #!/bin/sh
   [ "$GITHUB_REPOSITORY $GITHUB_EVENT_NAME $GITHUB_REF" = "<owner>/podkiln push refs/heads/main" ] && exit
   echo "This runner only accepts pushes to main." >&2
   exit 1
   EOF
   sudo chmod 755 /usr/local/bin/podkiln-runner-guard.sh
   echo ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/podkiln-runner-guard.sh | sudo tee -a /opt/actions-runner/.env
   cd /opt/actions-runner && sudo ./svc.sh stop && sudo ./svc.sh start
   ```

5. **Switch it on.** Create the variable `AUTO_DEPLOY` with the value `true` under **Settings → Secrets and variables → Actions → Variables**. With any other value nothing is installed; the tests still run. Every push to `main` also puts the finished image at `ghcr.io/<owner>/podkiln`, under its version and as `latest`. Your server does not need it, because it builds its own.

6. **Public repositories:** Under **Settings → Actions → General**, require approval for all external contributors. Otherwise a pull request could run its own code on your server. Read the workflow files of a pull request before you approve it.

## Backups

You need three things: the database, `.env` and the data folder, which also holds your [volumes](volumes.md). Without `PODKILN_SECRET_KEY` from `.env`, stored secrets cannot be read again.

```bash
docker compose exec -T db pg_dump -U podkiln podkiln > podkiln.sql
```

You can leave out the folder `models` if you are able to download the models again. [Images](images.md) are not in the backup. Podkiln downloads the ones from registries again, and those you built or loaded yourself you have to add again.

## Restoring a backup

Use a fresh installation with the same `.env`, and load the database before Podkiln starts for the first time:

```bash
docker compose up -d --wait db
docker compose exec -T db psql -U podkiln podkiln < podkiln.sql
docker compose up -d --build
```

## After a restart of the server

Podkiln starts by itself and brings back the pods that ran before and are set to [start again](pods.md#after-a-restart-of-the-server). All others stay off until you, an app or a visit to their page starts them.
