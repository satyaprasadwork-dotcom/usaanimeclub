# USA Anime Club

USA Anime Club is an anime-first live chat with Global Chat and user-created public or private Group Chats. Global Chat messages last 12 hours. Each user-created group, its messages, and its media expire 24 hours after the group is created. The app supports guest names, image and GIF attachments, emoji reactions, spoiler-labeling guidance, reporting, and shareable room links or IDs.

## Stack

- Static HTML, CSS, and vanilla JavaScript deployed to Hostinger from the GitHub `main` branch. AWS Amplify Gen 3 remains available for preview and alternate deployments.
- API Gateway HTTP API and AWS Lambda handle guest sessions, room membership, messages, reactions, invites, moderation, and media access. The stage has a 100 requests/second rate limit and 200 request burst limit.
- AWS AppSync Events delivers new messages and reaction updates over WebSockets.
- DynamoDB stores users, rooms, memberships, messages, presence, and reports. Global Chat messages and media expire after 12 hours; each group, its messages, and its media expire 24 hours after group creation; reports expire after 30 days. The scheduled expiry sweep removes room data and S3 media together. DynamoDB TTL backs up message, invite, and report cleanup.
- Private S3 stores images and GIFs. Short-lived upload policies enforce the 6 MB limit at S3, and download links are issued after room membership and media-expiry checks.

Guest sessions use signed random IDs, so people can pick a display name without an email or password. Names are unique. Private channel subscriptions are checked against room membership on the server.

## AWS backend

The backend template and Lambda source are in aws-backend. The stack creates a private media bucket, DynamoDB table, AppSync Events API, Lambda authorizer, HTTP API, scheduled expiry sweep, session signing key, and moderator key. Run scripts/deploy-chat-backend.ps1 from PowerShell to update a backend environment, deploy its CloudWatch operations stack, and refresh its Amplify variables. The environment defaults to preview; pass `-Environment production` for the production stack.

The moderator console is at `/moderation/`. Read the `usaanimeclub/<environment>/moderator-key` value in AWS Secrets Manager with an IAM identity permitted to access it, then enter it in the console. The key is never sent to the public page until a moderator enters it. Reports can be dismissed or removed; removing a message also resolves pending reports for that message.

The CloudWatch stack creates a dashboard plus alarms for Lambda errors, Lambda throttling, and API 5xx responses. Alarms have no notification target yet; they are visible in CloudWatch. Add an SNS email subscription if email alerts are wanted.

The static site requires two public endpoint values in `config.js` for Hostinger, or Amplify environment variables for Amplify deployments:

- USAA_CHAT_API_URL
- USAA_EVENTS_API_ID

Set `USAA_AWS_REGION` to `ap-south-1` if needed. `config.js` contains browser-visible endpoint identifiers, not secrets. The Amplify build reads these values from environment variables or a local `config.js` file. A production Amplify build fails if its API URL or Events API ID is missing.

## Live deployment

Hostinger is connected to this GitHub repository's `main` branch and deploys each push to `usaanimeclub.com`. The AWS chat backend is deployed separately with `scripts/deploy-chat-backend.ps1`; its production endpoint values are committed in `config.js` so the Hostinger build can connect to it. Never put AWS credentials, signing keys, or other secrets in that file.

The root `robots.txt` points crawlers to `sitemap.xml`. The sitemap includes the home page, chat guides, watch-party and spoiler guides, privacy, terms, and community guidelines; it excludes dynamic chat, invite, user-generated rooms, and the noindex moderator console. `llms.txt` summarizes the public pages and current product behavior for tools that choose to read that proposed format.

Google Search Console and Bing Webmaster Tools still require account access to verify the property and submit `https://usaanimeclub.com/sitemap.xml`. This repository does not have a connected webmaster-tools account.

## Amplify preview workflow

This is a separate preview path; the public `usaanimeclub.com` frontend is deployed by Hostinger from GitHub `main`. For an Amplify preview, AWS CLI v2 must be signed in to the account and region. Deploy the preview frontend with:

    aws amplifygen3 deploy --region ap-south-1 --profile usaanimeclub

The command publishes the configured static build to the preview environment. The AWS chat backend is a separate CloudFormation stack named `usaanimeclub-realtime-preview`. `scripts/deploy-production.ps1` updates the production CloudFormation stack and deploys an Amplify production frontend; it does not deploy the Hostinger site. Hostinger receives production frontend changes through the GitHub `main` branch integration.

To update the AWS production backend and its Amplify production environment, run:

    .\scripts\deploy-production.ps1

That script writes production API values to Amplify and deploys the Amplify frontend with `aws amplifygen3 deploy --env production`.

## Analytics

Google's `gtag.js` and Microsoft Clarity are installed on the home page and chat guides using the site owner's supplied identifiers. These are public browser-side tracking identifiers, not AWS credentials.

## Privacy and moderation

- The public pages state the owner-provided 13+ age rule and 30-day report retention.
- `/privacy-policy/` explains guest data and provides JSON export and guest deletion controls. The guest session must still be available in that browser.
- `/terms-and-conditions/` and `/community-guidelines/` describe the chat terms and reporting process.
- Reports include a report index and expiry time. Old messages, attached media, and reactions are removed when a moderator removes the reported message.
- Chat messages containing external links or common promotional phrases are rejected before saving or broadcasting. Links on `usaanimeclub.com` are allowed.

## Automated checks

Pull requests and pushes to `main` run `.github/workflows/quality.yml`. It builds the static Amplify output and runs Python `unittest` coverage for malformed requests, report retention, moderator access, and atomic invite redemption.

## API protection

AWS WAF is attached to the regional API Gateway REST API. A rate-based rule blocks a source IP after 10,000 requests in a rolling five-minute window; the stage throttle is 100 requests/second with a 200-request burst. The old HTTP API is retained only during endpoint migration and must be removed after Hostinger and Amplify use the new REST API URL.

## Product behavior

- Global Chat is open to all guests. The app offers three available name suggestions or accepts a name the user chooses.
- Members can create public or private groups, browse and join public groups, and share public room IDs or private invite links.
- Private invites expire with their group, within 24 hours after group creation, and allow up to 50 uses.
- Messages support text, emojis, image and GIF uploads, reactions, and community reports. Use room topics and clear labels to set spoiler boundaries; the chat does not hide message text.
- Group rooms expire 24 hours after creation. Message reads hide content after 12 hours in Global Chat; a group, its messages, media, memberships, and invites expire with the room. The scheduled sweep cleans up room partitions, reactions, and uploaded media; TTL backs up message, invite, and report cleanup.
- Images and GIFs are limited to PNG, JPEG, WebP, or GIF and 6 MB per file.
- Live room presence uses short-lived heartbeats; stale presence records stop counting after 90 seconds.

## Main files

- index.html, styles.css, app.js — chat interface
- aws-chat-client.js — browser API and AppSync Events adapter
- aws-backend/handler.py — HTTP API and chat logic
- aws-backend/authorizer.py — guest-token and room-membership checks for WebSockets
- aws-backend/template.json — preview AWS resources
- aws-backend/operations-template.json — CloudWatch dashboard and alarms
- scripts/build-amplify.mjs — static Amplify build
- guides/index.html — user guide and blog
- robots.txt, sitemap.xml, llms.txt — crawler and machine-readable site discovery files
- privacy/, terms/, community-guidelines/, moderation/ — site policies and moderator review UI




