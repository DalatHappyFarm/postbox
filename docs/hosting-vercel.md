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

4. Add a lifecycle rule that expires the prefix `uploads/` after 1 day, see [Direct upload from the browser](#direct-upload-from-the-browser).
5. Add a CORS rule for the sites that have the widget, see the same section.

Optional: add a second lifecycle rule that expires every object after the largest `imageRetentionDays` of your mailboxes (90 days by default).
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

With an S3 bucket, the web widget sends its images straight to the bucket.
It asks Postbox for a presigned `PUT` URL for each image, then sends the image to the bucket with `fetch`.
The letter then holds only the text and the ids of the images.
So the body limit of the function does not apply to the images.
The role of step 4 needs no new right: `s3:PutObject` on `<bucket>/*` also covers the presigned URL.
Two settings of the bucket make this work.

**1. A CORS rule for `PUT`.**
A browser refuses to send an image to the bucket without it.
Allow the method `PUT` and the header `content-type`.
Allow the origin of each site that has the widget, with the scheme and the port, and no path.
The origin of your Postbox is not needed, because the dashboard does not upload this way.
In the AWS console, open the bucket, then Permissions, then Cross-origin resource sharing (CORS), and paste:

```json
[
  {
    "AllowedOrigins": ["https://<your-site>"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

If you cannot set the CORS rule, set the environment variable `DIRECT_UPLOAD` to `off`.
The widget then sends its images through the function, and the limits of [Limits on Vercel](#limits-on-vercel) apply to it.

If a site has a Content Security Policy, its `connect-src` must also allow the bucket, for example `https://<bucket>.s3.<region>.amazonaws.com`.
Without the CORS rule, the widget shows "Could not reach the server" and the browser console shows a CORS error for the bucket.

**2. A lifecycle rule for `uploads/`.**
Postbox writes each uploaded image first under the key `uploads/<random>/<n>.<ext>`.
The submit moves the image to the final key of the letter and deletes the first object.
A tester who uploads and never sends leaves an object behind, and Postbox cannot see it.
Add a lifecycle rule that expires the prefix `uploads/` after 1 day.
In the AWS console, open the bucket, then Management, then Create lifecycle rule, choose the prefix `uploads/`, and set the expiry to 1 day.
Or use the AWS CLI:

```sh
aws s3api put-bucket-lifecycle-configuration --bucket <bucket> --lifecycle-configuration '{
  "Rules": [{
    "ID": "expire-staging-uploads",
    "Status": "Enabled",
    "Filter": { "Prefix": "uploads/" },
    "Expiration": { "Days": 1 },
    "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 }
  }]
}'
```

Check that it works: open your site, send a letter with a screenshot, and look at the network tab.
You see one `POST /api/uploads`, one `PUT` to the bucket for each image, and one `POST /api/submit` with a small JSON body.
If `GET /api/limits` says `"upload": "multipart"`, the storage is not S3 and the widget sends the images in the submit as before.

## Cloudinary in place of S3

You can keep the images in Cloudinary, and then you need no AWS account.
Skip steps 2, 3 and 4, and the direct upload section.
In step 5, set these environment variables for Production, in place of the `S3_*` names and `AWS_ROLE_ARN`:

| Name | Value |
|---|---|
| `STORAGE` | `cloudinary` |
| `CLOUDINARY_CLOUD_NAME` | The cloud name of your Cloudinary account |
| `CLOUDINARY_API_KEY` | The API key |
| `CLOUDINARY_API_SECRET` | The API secret. Mark it as sensitive |
| `MAX_TOTAL_BYTES` | `4000000` |
| `MAX_IMAGE_BYTES` | `4000000` |

In place of the three `CLOUDINARY_*` values you can set `CLOUDINARY_URL`.
The two limits keep a submit under the body limit of a Vercel Function, see [Limits on Vercel](#limits-on-vercel).
The widget sends its images through the function.

Deploy again after you add the variables.
Then send a test letter with a screenshot, open it in the dashboard, and find the asset in the Cloudinary Media Library.
If it fails, the function log shows `cloudinary put failed` or `cloudinary get failed` with the status.
A `401` means that the key, the secret or the signature is wrong.
See [Cloudinary](self-hosting.md#cloudinary) for how Postbox keeps the images private.

## Limits on Vercel

A Vercel Function accepts a request body of 4.5 MB at most.
The web widget is not held to it, because it sends its images straight to the bucket, see [Direct upload from the browser](#direct-upload-from-the-browser).
The default limits of Postbox (15 MB in total) work for the widget.
With `DIRECT_UPLOAD=off`, the widget sends its images in the submit, and it needs the lower limits below too.

The React Native kit still sends its images in the submit.
A larger submit gets the Vercel error `413 FUNCTION_PAYLOAD_TOO_LARGE`, before Postbox sees it.
If your apps use the kit, lower the limits below that ceiling:

| Name | Value |
|---|---|
| `MAX_TOTAL_BYTES` | `4000000` |
| `MAX_IMAGE_BYTES` | `4000000` |

The limits apply to the widget too, so it then compresses its images to fit.
The web widget and the kit read the limits from `GET /api/limits`.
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
