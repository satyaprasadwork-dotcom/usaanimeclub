# USA Anime Club

USA Anime Club is an anime-first live chat with Global Chat and user-created public or private Group Chats. It supports guest names, message history for 12 hours, image and GIF attachments, emoji reactions, spoiler marking, reporting, and shareable room links or IDs.

## Stack

- Static HTML, CSS, and vanilla JavaScript deployed to Hostinger from the GitHub `main` branch. AWS Amplify Gen 3 remains available for preview and alternate deployments.
- API Gateway HTTP API and AWS Lambda handle guest sessions, room membership, messages, reactions, invites, and media access.
- AWS AppSync Events delivers new messages and reaction updates over WebSockets.
- DynamoDB stores users, rooms, membership, messages, presence, and reports. Message and media metadata expires after 12 hours; a scheduled sweep queries an expiry index every minute, with DynamoDB TTL as backup.
- Private S3 stores images and GIFs. Short-lived upload policies enforce the 6 MB limit at S3, and download links are issued after room membership and media-expiry checks.

Guest sessions use signed random IDs, so people can pick a display name without an email or password. Names are unique. Private channel subscriptions are checked against room membership on the server.

## AWS backend

The backend template and Lambda source are in aws-backend. The stack creates a private media bucket, DynamoDB table, AppSync Events API, Lambda authorizer, HTTP API, scheduled expiry sweep, and a Secrets Manager signing key. Run scripts/deploy-chat-backend.ps1 from PowerShell to update a backend environment and refresh its Amplify variables. The environment defaults to preview; pass `-Environment production` for the production stack.

The static site requires two public endpoint values in `config.js` for Hostinger, or Amplify environment variables for Amplify deployments:

- USAA_CHAT_API_URL
- USAA_EVENTS_API_ID

Set `USAA_AWS_REGION` to `ap-south-1` if needed. `config.js` contains browser-visible endpoint identifiers, not secrets. The Amplify build reads these values from environment variables or a local `config.js` file. A production Amplify build fails if its API URL or Events API ID is missing.

## Live deployment

Hostinger is connected to this GitHub repository's `main` branch and deploys each push to `usaanimeclub.com`. The AWS chat backend is deployed separately with `scripts/deploy-chat-backend.ps1`; its production endpoint values are committed in `config.js` so the Hostinger build can connect to it. Never put AWS credentials, signing keys, or other secrets in that file.

The root `robots.txt` points crawlers to `sitemap.xml`. The sitemap contains only the public home and guide pages; it excludes dynamic chat, invite, and user-generated room URLs. `llms.txt` summarizes the public pages and current product behavior for tools that choose to read that proposed format.

## Amplify preview workflow

This is a separate preview path; the public `usaanimeclub.com` frontend is deployed by Hostinger from GitHub `main`. For an Amplify preview, AWS CLI v2 must be signed in to the account and region. Deploy the preview frontend with:

    aws amplifygen3 deploy --region ap-south-1 --profile usaanimeclub

The command publishes the configured static build to the preview environment. The AWS chat backend is a separate CloudFormation stack named `usaanimeclub-realtime-preview`. `scripts/deploy-production.ps1` updates the production CloudFormation stack and deploys an Amplify production frontend; it does not deploy the Hostinger site. Hostinger receives production frontend changes through the GitHub `main` branch integration.

To update the AWS production backend and its Amplify production environment, run:

    .\scripts\deploy-production.ps1

That script writes production API values to Amplify and deploys the Amplify frontend with `aws amplifygen3 deploy --env production`.

## Analytics

Google's `gtag.js` and Microsoft Clarity are installed on the home page and chat guides using the site owner's supplied identifiers. These are public browser-side tracking identifiers, not AWS credentials.

## Product behavior

- Global Chat is open to all guests. The app offers three available name suggestions or accepts a name the user chooses.
- Members can create public or private groups, browse and join public groups, and share public room IDs or private invite links.
- Private invites expire after seven days and allow up to 50 uses.
- Messages support text, emojis, image and GIF uploads, reactions, spoiler marking, and community reports.
- Message reads hide content older than 12 hours. The scheduled sweep deletes expired message and media records, and DynamoDB TTL provides a second cleanup path.
- Images and GIFs are limited to PNG, JPEG, WebP, or GIF and 6 MB per file.
- Live room presence uses short-lived heartbeats; stale presence records stop counting after 90 seconds.

## Main files

- index.html, styles.css, app.js — chat interface
- aws-chat-client.js — browser API and AppSync Events adapter
- aws-backend/handler.py — HTTP API and chat logic
- aws-backend/authorizer.py — guest-token and room-membership checks for WebSockets
- aws-backend/template.json — preview AWS resources
- scripts/build-amplify.mjs — static Amplify build
- guides/index.html — user guide and blog
- robots.txt, sitemap.xml, llms.txt — crawler and machine-readable site discovery files


