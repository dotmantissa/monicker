# Monicker privacy notice

Monicker is a read-only Bitbucket Cloud app that runs on Atlassian Forge. This notice describes what Monicker does with repository data when you scan branches or review a repair.

## What Monicker reads

When you request a scan or repair review, Monicker uses your Bitbucket access to read repository metadata, branch references, commit identifiers, the repository's Monicker policy, and the JSON configuration file named in that policy. Configure Monicker only with non-secret configuration files, and do not put personal data in the policy or fixture.

## Where the data goes

Monicker processes these reads in Atlassian Forge and returns the results to your Bitbucket browser session. The app does not write to the repository, persist repository contents in app storage, or send them to external services. Monicker's diagnostic logs record the kind of request, its status, elapsed time, and request count rather than repository contents. Atlassian's handling of data in Bitbucket Cloud and Forge is described in the [Atlassian Privacy Policy](https://www.atlassian.com/legal/privacy-policy).

## What you can share

The scan hides configuration values by default. If you choose to reveal values or open a repair preview, the app can display configuration values in your browser. Review JSON can also contain those values. Check the contents before copying or sharing it.

## Contact

For general questions, use the [Monicker issue tracker](https://github.com/dotmantissa/monicker/issues). The issue tracker is public; don't include private repository content, credentials, or personal information in an issue.
