/**
 * The text of the platform's legal documents.
 *
 * Kept as a seed rather than a hardcoded page so a super admin can revise it from the
 * platform admin UI (PUT /platform/legal/:type) without a deploy — the pages render
 * whatever the database holds.
 *
 * These are drafts written to match how the platform actually behaves today. They are
 * not legal advice: have someone qualified review them against how you really operate
 * before you rely on them in an API access review.
 */


const COMPANY = `<strong>Soocify FZE LLC</strong> (سوسيفاي م م ح ذ م م), a free zone establishment registered in the <strong>Sharjah Publishing City (SPC) Free Zone</strong> under Formation No. 4434030`;
const ADDRESS = `Business Centre, Sharjah Publishing City Free Zone, Sharjah, United Arab Emirates`;

export const PRIVACY_POLICY_VERSION = '2.0';

export const PRIVACY_POLICY_HTML = `
<p><strong>Effective date:</strong> the date shown above. This Privacy Policy explains how Soocify collects, uses, stores, shares and protects personal data, in line with applicable UAE data protection law, including <strong>Federal Decree-Law No. 45 of 2021 on the Protection of Personal Data (PDPL)</strong>.</p>

<p><strong>Who we are.</strong> This policy covers <strong>Soocify</strong>: the website at soocify.com, its web and mobile apps, its browser extension, its API and its connectors for AI assistants (together, the &ldquo;Service&rdquo;). The Service is operated by ${COMPANY}, ${ADDRESS}, which is the controller of your personal data. &ldquo;Soocify&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo; and &ldquo;our&rdquo; mean Soocify FZE LLC. &ldquo;You&rdquo; means the person, or the company or other organisation, that uses the Service. Contact: <a href="mailto:support@soocify.com">support@soocify.com</a>.</p>

<h2>1. Who This Policy Covers</h2>
<p>Individuals, businesses, agencies and creators who create a Soocify account, their team members, and the social media accounts, pages, channels, ad accounts and community servers they choose to connect. Where an agency workspace manages accounts for clients, this policy also covers those client accounts, which may only be connected with the authorisation of someone who administers them.</p>

<h2>2. What We Collect</h2>
<h3>Account and workspace information</h3>
<p>Your name, email address, password (stored only as a hash), workspace name, account type (Company, Agency or Creator), role and permissions, notification preferences, and sign-in records. For paid plans we keep billing records and invoices. Card details are handled by our payment processor (Stripe) and never reach our servers.</p>

<h3>Connected social accounts</h3>
<p>When you connect an account on a supported platform, including Meta (Facebook Pages, Instagram, Threads and WhatsApp), TikTok, YouTube and Google Business Profile, X/Twitter, LinkedIn, Pinterest, Bluesky, Mastodon and Discord, the platform gives us an access token and usually a refresh token. We store tokens encrypted and use them only within the permissions you granted. We also store the profile details the platform returns, such as account name, handle or page ID, profile picture and follower count. We never receive your password for a connected platform.</p>

<h3>Discord servers</h3>
<p>Discord is connected by adding the Soocify bot to a server you manage. We store the server's ID, name and icon, its list of channels, your chosen default channel and the permissions you granted the bot. When you or an AI assistant you have connected asks for it, we read recent messages in a channel you name, the server's roles and channels, and members matching a search, so that we can post, edit or pin messages, manage events, channels, roles, rules and AutoMod, and carry out moderation actions you request. We do not read or store messages in the background, and we keep no copy of a server's member list.</p>

<h3>Content, media and collaboration data</h3>
<p>Posts and threads you write, images, audio and video you upload or edit, captions, schedules, queues, categories, hashtag sets, link-in-bio pages and short links, RSS/Atom feed imports, approval workflows, review comments, and agency client records and invoices.</p>

<h3>Data from connected platforms</h3>
<p>For accounts you connect, we retrieve your published posts and their media, engagement metrics (such as views, reach, likes, comments, shares, saves and clicks), and, for the Unified Inbox, comments, reviews and direct messages where the platform allows it. For competitor tracking we collect only publicly available information about public profiles you choose to follow. We do not build profiles of people who have not authorised us.</p>

<h3>Ad accounts</h3>
<p>If you connect an ad account (for example through Meta), we read its campaigns, budgets, audiences and performance figures, and create, change, pause or boost campaigns only when you, or an AI assistant you have connected, instruct us to.</p>

<h3>AI features</h3>
<p>When you use AI Studio, the AI assistant, auto-captions or other AI tools, we process the prompts, brand settings, website addresses, past posts and media you provide or select, to produce captions, images, videos, transcripts, plans or replies.</p>

<h3>AI assistants and developer access</h3>
<p>You can connect an external AI assistant (such as Claude) through our MCP connector, or build your own integration with an API key. That assistant or integration can then read and act on your workspace data within the scope you approved. What the assistant's provider does with the data it receives is governed by that provider's own terms and privacy policy.</p>

<h3>Technical data</h3>
<p>IP address, browser and device type, session records, sign-in times, and sync and publishing logs, including errors returned by platforms. We use essential cookies and browser storage to keep you signed in and remember your preferences.</p>

<h2>3. How We Use Your Data</h2>
<ul>
<li>To compose, schedule and publish the content you instruct us to publish, and to edit or delete it where the platform allows</li>
<li>To run the Unified Inbox, analytics, competitor tracking, content sources, community and ads features</li>
<li>To provide the AI features you request</li>
<li>To manage workspaces, team permissions, client access, approvals, creator engagements, billing and support</li>
<li>To sync channels, send notifications, keep the Service secure, enforce plan limits and fix faults</li>
</ul>
<p>We do <strong>not</strong> sell personal data. We do <strong>not</strong> sell or pass on data obtained from connected platforms, use it for advertising by others, or use your private content or audience data to train public or third-party AI models.</p>

<h2>4. Platform-Specific Terms</h2>
<p><strong>YouTube and Google.</strong> Soocify uses the YouTube API Services. By connecting YouTube you also agree to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>, and Google's handling of your data is described in the <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google Privacy Policy</a>. You can revoke Soocify's access at any time from your <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener">Google security settings</a>. Soocify's use of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<p><strong>Meta.</strong> You can remove Soocify from your Facebook or Instagram settings (Apps and Websites / Business Integrations) at any time. To ask us to delete data we received from Meta, disconnect the account in Soocify or email <a href="mailto:support@soocify.com">support@soocify.com</a>.</p>
<p><strong>Other platforms.</strong> Each connected platform's own terms and privacy policy also apply to your use of that platform, and you can revoke Soocify's access from that platform's settings.</p>

<h2>5. Who We Share Data With</h2>
<p>Only with the service providers we need to run Soocify, and only as far as necessary:</p>
<ul>
<li><strong>The platforms you connect</strong>, to publish, sync, reply and manage on your instruction</li>
<li><strong>Cloud hosting, database and media storage providers</strong>. Uploaded media is served from public links so that platforms can fetch it when publishing.</li>
<li><strong>AI model providers</strong> (such as Google Gemini and OpenAI), to process the inputs you submit to AI features</li>
<li><strong>Email delivery and payment providers</strong> (including Stripe), to send messages and invoices and to take payments</li>
<li><strong>AI assistants and integrations you connect</strong>, within the scope you approve</li>
</ul>
<p>We may also disclose information where UAE law, a court or a regulator requires it, or to protect the rights and safety of our users.</p>

<h2>6. How Long We Keep Data</h2>
<ul>
<li><strong>Tokens for connected accounts:</strong> until you disconnect the account or close your Soocify account. Disconnecting deletes the stored tokens. Removing the Soocify bot from a Discord server ends our access to it.</li>
<li><strong>Your content:</strong> while your account is active. Deleting a post in Soocify does not delete it from a platform where it was already published unless you choose that option.</li>
<li><strong>Uploaded media:</strong> while a post or your media library uses it. Unused uploads are deleted automatically.</li>
<li><strong>Synced platform data and analytics:</strong> refreshed by regular syncs and deleted when you disconnect the account or close your Soocify account.</li>
<li><strong>Account and billing records:</strong> deleted when you close your account, except records UAE law requires us to keep for tax, audit or accounting purposes.</li>
</ul>

<h2>7. Your Rights</h2>
<p>Subject to applicable law, including the PDPL, you may ask to access your personal data, receive a copy, have it corrected or deleted, restrict or object to some processing, and withdraw consent where we rely on it. You can disconnect any account from the Social Accounts page at any time.</p>
<p>To exercise these rights, email <a href="mailto:support@soocify.com">support@soocify.com</a>. We will verify your identity and your control of the relevant account, and reply within 30 days.</p>

<h2>8. Security</h2>
<p>Platform tokens and API secrets are encrypted at rest, and traffic is encrypted in transit (HTTPS/TLS). Access to production systems is limited to authorised personnel, and API keys and assistant connections are limited to the scopes you grant. No system is free of risk. If a breach puts your personal data at risk, we will notify you and the relevant authorities promptly.</p>

<h2>9. International Transfers</h2>
<p>Some of our providers process data outside the UAE. Where data is transferred abroad, we rely on contractual and technical safeguards that meet UAE data protection requirements.</p>

<h2>10. Children</h2>
<p>Soocify is a business tool and is not intended for anyone under 18. We do not knowingly collect personal data from children.</p>

<h2>11. Changes to This Policy</h2>
<p>If we change this policy materially, we will update the version and effective date above and notify account holders. Continuing to use Soocify after the change takes effect means you accept the revised policy.</p>

<h2>12. Contact</h2>
<p><strong>Soocify FZE LLC</strong>, ${ADDRESS}<br>Formation No. 4434030<br>Privacy and support: <a href="mailto:support@soocify.com">support@soocify.com</a></p>
`;

export const TERMS_VERSION = '2.0';

export const TERMS_HTML = `
<p><strong>Effective date:</strong> the date shown above. These Terms and Conditions govern your use of <strong>Soocify</strong>: the website at soocify.com, its web and mobile apps, its browser extension, its API and its connectors for AI assistants (together, the &ldquo;Service&rdquo;).</p>

<p><strong>Who we are.</strong> The Service is operated by ${COMPANY}, ${ADDRESS}. &ldquo;Soocify&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo; and &ldquo;our&rdquo; mean Soocify FZE LLC. &ldquo;You&rdquo; means the person, or the company or other organisation, that uses the Service. Contact: <a href="mailto:support@soocify.com">support@soocify.com</a>.</p>

<p>By creating an account or using Soocify you agree to these Terms and to our <a href="/privacy">Privacy Policy</a>. If you accept them for a company, agency or other organisation, you confirm you have authority to bind it.</p>

<h2>1. Your Account</h2>
<p>You must be at least 18 and able to enter a binding contract, give accurate details, and keep your sign-in secure. You are responsible for everything done through your account, including by team members you invite and by API keys and AI assistants you connect.</p>

<h2>2. What Soocify Provides</h2>
<ul>
<li><strong>Publishing and scheduling:</strong> writing, queuing, scheduling, publishing, editing and deleting posts, threads, images and video across connected channels</li>
<li><strong>Unified Inbox and syncing:</strong> comments, reviews and messages from connected channels, with automatic and manual syncs</li>
<li><strong>Analytics and competitor tracking</strong></li>
<li><strong>Media tools:</strong> media library, image and video editing, music and auto-captions, within your plan's storage</li>
<li><strong>AI features:</strong> caption, image and video generation, content plans, brand voice learning and an AI assistant</li>
<li><strong>Discord:</strong> posting to and managing Discord servers you add the Soocify bot to</li>
<li><strong>Ads:</strong> creating and managing ad campaigns on connected ad accounts</li>
<li><strong>Agency and client tools:</strong> client workspaces, team access, approvals and client invoicing</li>
<li><strong>Creator marketplace:</strong> tools for brands and agencies to find creators and manage engagements</li>
<li><strong>Developer API, webhooks and AI assistant connectors</strong>, where your plan includes them</li>
</ul>
<p>We act on your instructions. We do not pre-screen or endorse your content and are not its publisher.</p>

<h2>3. Connected Platforms</h2>
<p>Connect only accounts, pages, channels, ad accounts and servers that you own or are authorised to manage. Each platform's own terms and policies continue to apply to what you do there. In particular, by using Soocify's YouTube features you agree to be bound by the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>.</p>
<p>Platforms can change or withdraw their APIs, limit requests, expire access or reject content without notice. We are not responsible for features becoming unavailable, or for posts or actions failing, because of a platform's decisions or outages.</p>

<h2>4. Discord Servers</h2>
<p>You may add the Soocify bot only to servers where you have permission to manage the server. If you allow server management, Soocify can create, change and delete channels, roles, rules, events and AutoMod rules, and time out, kick or ban members, but only when you or an AI assistant you have connected asks it to. Many of these actions cannot be undone. Check each request before you confirm it. You are responsible for the actions taken in your server and for following Discord's terms and community guidelines.</p>

<h2>5. AI Features and AI Assistants</h2>
<p>AI features use third-party models and the material you provide. Their output can be wrong, incomplete or similar to existing work. Review everything before you publish it. AI features use credits according to your plan.</p>
<p>If you connect an external AI assistant or integration, it acts with the permissions you approved, and its actions (including publishing, deleting, moderating and spending on ads) count as your instructions. Grant only the access you need, and disconnect it when you no longer use it.</p>

<h2>6. Advertising</h2>
<p>Ad spend is charged by the ad platform to the payment method on your ad account, not by Soocify. You are responsible for the campaigns, budgets and ad content you or your connected assistants set up, and for following the ad platform's policies. We do not guarantee any ad's results.</p>

<h2>7. Agencies and Clients</h2>
<p>If you run an agency workspace, you confirm you have each client's authorisation to connect their channels and publish for them. Approval and invoicing features are tools only. Commercial terms, tax and payment disputes between you and your clients are between you and them.</p>

<h2>8. Creator Marketplace</h2>
<p>Unless we agree otherwise in writing, Soocify only provides the technology and is not a party to agreements between brands or agencies and creators. We do not guarantee any creator's availability, work or results.</p>

<h2>9. Your Content</h2>
<p>You keep ownership of everything you upload or create. You give Soocify a worldwide, non-exclusive, royalty-free licence to host, store, process, transcode and transmit it, including serving media from public links where platforms need to fetch it, only to provide and improve the Service.</p>
<p>You must hold every right your content needs, including for music, stock media, trademarks and the people shown in it.</p>

<h2>10. Acceptable Use</h2>
<p>You may not use Soocify to:</p>
<ul>
<li>publish unlawful, defamatory, fraudulent, misleading, hateful or infringing content, or content that breaches someone's privacy</li>
<li>break UAE law, including Federal Decree-Law No. 34 of 2021 on Combatting Rumours and Cybercrimes, UAE media and advertising rules, or data protection law</li>
<li>send spam, impersonate anyone, harass people, scrape data against platform rules, or get around rate limits or plan limits</li>
<li>upload malware, probe or disrupt our systems, or share access outside your authorised team</li>
</ul>
<p>We may suspend or close accounts that break these rules.</p>

<h2>11. Plans, Billing and Taxes</h2>
<p>Paid plans are billed in advance, monthly or yearly, and renew automatically until cancelled before the renewal date. Free trials become paid plans at the end of the trial unless cancelled. Cancelling stops future charges. Fees already paid, used credits and part periods are not refunded, except where UAE law requires it.</p>
<p>Plan limits (such as channels, seats, clients, storage, syncs and AI credits) apply per plan. Prices exclude applicable taxes, including UAE VAT where it applies. We will give reasonable notice before changing prices.</p>

<h2>12. Availability</h2>
<p>We work to keep Soocify reliable but do not promise it will be uninterrupted or error-free. Scheduled posts and syncs depend on platforms accepting our requests at the time. When one fails, we record the error so you can reconnect or retry.</p>

<h2>13. Ending the Agreement</h2>
<p>You may close your account at any time from settings or by contacting support. We may suspend or close it for breach of these Terms, suspected unlawful activity or non-payment. When an account is closed, its data and tokens are deleted as described in the Privacy Policy, subject to legal retention requirements.</p>

<h2>14. Disclaimers, Liability and Indemnity</h2>
<p>As far as the law allows, Soocify is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without warranties. We are not liable for indirect, incidental, special or consequential loss, or for lost profits, revenue, goodwill or data.</p>
<p>As far as the law allows, our total liability for any claim relating to Soocify or these Terms is limited to the subscription fees you paid us in the 12 months before the claim. Nothing in these Terms excludes liability that UAE law does not allow to be excluded.</p>
<p>You will indemnify Soocify and its officers and staff against claims, losses and costs arising from your content, connected accounts, servers and ad accounts, the actions of assistants you connect, your client relationships, or your breach of these Terms or a platform's rules.</p>

<h2>15. Governing Law</h2>
<p>These Terms, and any dispute arising from them, are governed by the federal laws of the United Arab Emirates as applied in the Emirate of Sharjah. The courts of Sharjah have exclusive jurisdiction.</p>

<h2>16. Changes</h2>
<p>We may update these Terms. We will notify account holders of material changes by email or in the app and update the version and effective date above. Continuing to use Soocify after a change takes effect means you accept it.</p>

<h2>17. Contact</h2>
<p><strong>Soocify FZE LLC</strong>, ${ADDRESS}<br>Formation No. 4434030<br>Support: <a href="mailto:support@soocify.com">support@soocify.com</a></p>
`;
