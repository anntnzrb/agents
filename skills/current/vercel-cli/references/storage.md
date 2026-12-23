# Blob Storage

`vercel blob` uploads, lists, copies, and deletes files in Vercel Blob. Uploads and copies state their access level.

```bash
vercel blob put ./image.png --access private             # upload
vercel blob put ./image.png --access public --pathname images/photo.png
vercel blob list                                         # list blobs
vercel blob list --prefix images/                        # filter by prefix
vercel blob get <url-or-pathname> --access private       # download
vercel blob copy <from> <to-pathname> --access private   # copy
vercel blob delete <pathname>                            # delete; see below
```

Agents confirm a deletion with `--confirm-name <pathname>`, one per blob, only after a person approves.

## Store Management

```bash
vercel blob list-stores
vercel blob create-store my-store --access private
vercel blob get-store <store-id>
vercel blob delete-store <store-id>
```
