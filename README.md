# RemoteWatcher

This watcher supplements the built-in file watcher with custom logic for
critical files that need special handling on change.

## Committed-code hygiene

Committed files must not contain absolute personal paths, machine or device
hostnames, tunnel hostnames or account names. Runtime configuration — gateway
origins, allowed hosts, credentials — belongs in the environment or build
configuration, with a documented placeholder in `.env.example`. Tests assert
against those placeholders, never against a real device name. Required settings
have no default and fail closed naming the variable: a default credential that
works is a credential, whatever its binding.
