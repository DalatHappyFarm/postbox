# Postbox on Vercel

How to run Postbox on Vercel, with a Neon database and an AWS S3 bucket for images.
Vercel reaches S3 through OpenID Connect (OIDC), so you store no long-lived AWS key.

[Back to self-hosting](self-hosting.md) · [All docs](README.md)

## How it fits together

- Vercel serves the dashboard from `public/`, with the headers of `vercel.json`.
- One Vercel Function, `api/index.ts`, answers every `/api/*` request with the same code as the other hosts.
- Neon holds the letters. Postbox reaches it with the `DATABASE_URL` secret.
- An S3 bucket holds the images. The function trades its Vercel OIDC token for short-lived AWS keys, so the bucket needs no access key.

Replace each name in `<angle brackets>` with your own value:

| Name | Meaning |
|---|---|
| `<team-slug>` | The path of your Vercel team URL, for example `vercel.com/<team-slug>` |
| `<project>` | The name of the Vercel project |
| `<account-id>` | Your AWS account id (12 digits) |
| `<bucket>` | The name of your S3 bucket |
| `<region>` | The AWS region of the bucket, for example `eu-central-1` |

## 1. Create the database

1. Create a Neon project, and copy its connection string.
2. Apply the schema from a clone of the repository.
   Keep the connection string in the environment. Never commit it.

```sh
git clone https://github.com/DalatHappyFarm/postbox.git
cd postbox
pnpm install
DATABASE_URL='postgres://...' pnpm db:migrate
```

Run the same command again after each update, see [Updating](self-hosting.md#updating).

## 2. Create the bucket

1. In the AWS console, create an S3 bucket in `<region>`.
2. Leave Block Public Access switched on for all four settings.
   Postbox serves every image through its API, so the bucket never needs to be public.
3. Do not add a bucket policy that grants access to anyone else.

Optional: add a lifecycle rule that expires every object after the largest `imageRetentionDays` of your mailboxes (90 days by default).
It is a safety net, because Postbox already deletes images after the days of each mailbox, see [Image retention](self-hosting.md#image-retention).

## 3. Add Vercel as an identity provider

In the AWS console, open IAM, then Identity providers, then Add provider.

1. Choose OpenID Connect.
2. Set the Provider URL to `https://oidc.vercel.com/<team-slug>`.
3. Set the Audience to `https://vercel.com/<team-slug>`.
4. Select Add provider.

This is the Team issuer mode, which is the default of a Vercel project.
If your project uses the Global issuer mode, set the Provider URL to `https://oidc.vercel.com`, and use `oidc.vercel.com` in the condition keys of step 4.
Find the setting in the Vercel project: Settings, Security, Secure backend access with OIDC federation.

## 4. Create the IAM role

Create an IAM role of the type Web identity, or create a role and paste the trust policy below.
The trust policy lets one Vercel project assume the role, and nothing else.
The `sub` value names the team, the project and the environment.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<account-id>:oidc-provider/oidc.vercel.com/<team-slug>"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "oidc.vercel.com/<team-slug>:aud": "https://vercel.com/<team-slug>",
          "oidc.vercel.com/<team-slug>:sub": "owner:<team-slug>:project:<project>:environment:production"
        }
      }
    }
  ]
}
```

Add one permissions policy to the role.
It gives the three rights that Postbox needs, on the objects of this bucket only:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::<bucket>/*"
    }
  ]
}
```

Do not add `s3:ListBucket` or a wildcard action.
Postbox does not need them.
Copy the ARN of the role: `arn:aws:iam::<account-id>:role/<role-name>`.

A preview deployment has `environment:preview` in its `sub`.
The trust policy above does not match it, so a preview deployment cannot reach the bucket.
Use a second role and a second bucket for previews if you need them.

## 5. Create the Vercel project

1. In Vercel, import the Git repository of your Postbox.
2. Choose Other as the framework preset, and leave the build command and the output directory empty.
   `vercel.json` already sets them.
3. Set the Node.js version of the project to 22.x or 24.x (Settings, General).
4. Add these environment variables for Production, then deploy.

| Name | Value |
|---|---|
| `DATABASE_URL` | The Neon connection string |
| `ADMIN_TOKEN` | A long random token (`openssl rand -hex 32`) |
| `STORAGE` | `s3` |
| `S3_BUCKET` | `<bucket>` |
| `S3_REGION` | `<region>` |
| `AWS_ROLE_ARN` | The ARN of the role from step 4 |

Set `S3_REGION` yourself.
Postbox does not read the `AWS_REGION` variable of Vercel, because Vercel changes it with the region where the function runs.
Do not set `S3_ACCESS_KEY_ID` or `S3_SECRET_ACCESS_KEY`.
When `AWS_ROLE_ARN` is set, Postbox ignores them.

Mark `DATABASE_URL` and `ADMIN_TOKEN` as sensitive.
Vercel then hides them in the dashboard after you save them.

## 6. Check it

1. Open the address of the deployment, and sign in with the admin token.
2. Connect the CLI, and create a mailbox:

```sh
postbox login https://<your-deployment>.vercel.app <ADMIN_TOKEN>
postbox project add my-app "My App"
```

3. Send a test letter with a screenshot from your app or site, then open it in the dashboard.
4. In the AWS console, check that the bucket holds the image under the key of the letter.

If the submit answers `500 {"error":"could not store images"}`, or an image does not show, read the function log in Vercel (Logs).
Postbox logs the status and the AWS error code, never the token or the image.

| Log text | Cause |
|---|---|
| `sts failed: 400 InvalidIdentityToken` | The provider URL or the audience in AWS does not match the Vercel team |
| `sts failed: 403 AccessDenied` | The `sub` or `aud` condition of the trust policy does not match the project or the environment |
| `s3 put failed: 403 AccessDenied` | The permissions policy misses a right, or names another bucket |
| `s3 put failed: 400 AuthorizationHeaderMalformed` or `301 PermanentRedirect` | `S3_REGION` is not the region of the bucket |
| An answer `500 {"error":"misconfigured"}` | `DATABASE_URL`, `ADMIN_TOKEN` or the storage settings are missing |

## Direct upload from the browser

Postbox sends the images through the function today.
A later version lets the browser send an image straight to S3 with a presigned `PUT`.
For that, the bucket needs a CORS rule.
Add it when that version arrives.
Allow the method `PUT` and the header `content-type`.
Allow the origin of your Postbox and the origin of each site that has the widget.

## Limits on Vercel

A Vercel Function accepts a request body of 4.5 MB at most.
A larger submit gets the Vercel error `413 FUNCTION_PAYLOAD_TOO_LARGE`, before Postbox sees it.
The default limits of Postbox allow 15 MB, so lower them below that ceiling:

| Name | Value |
|---|---|
| `MAX_TOTAL_BYTES` | `4000000` |
| `MAX_IMAGE_BYTES` | `4000000` |

The web widget and the React Native kit read the limits from `GET /api/limits` and compress the images to fit.
Vercel can raise the body limit to 20 MiB on some plans, see the page "Vercel Functions Limits" in the Vercel docs.
Set the Postbox limits to match.

## The client address

Postbox counts submits per client address for the rate limits.
On Vercel it reads the header `x-real-ip`, which Vercel sets itself.
A caller cannot forge it.
If another proxy sits in front of Vercel, set `CLIENT_IP_HEADER`, see [Client address](self-hosting.md#client-address).

## Permissions and secrets

- The role has no rights outside the objects of one bucket.
- The AWS keys last one hour by default, and Postbox renews them 5 minutes before they end.
- The Vercel OIDC token is valid for a short time and only for your project and environment.
- Postbox never logs or returns a token, a key or an image body.

To rotate the admin token, put a new `ADMIN_TOKEN` in Vercel and deploy again.
