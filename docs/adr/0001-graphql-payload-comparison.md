# Compare both payload formats through GraphQL

Every full-hierarchy read uses the same GraphQL endpoint and a JSON response envelope. The experiment crosses three PostgreSQL storage formats with two response formats: typed GraphQL node fields and a Base64 string containing the typed Protobuf hierarchy.

Matching storage and response formats can reuse the stored representation where the response contract permits it. In particular, the Protobuf-to-Protobuf path can Base64-encode the stored bytes directly. This captures the practical benefit of avoiding a decode and re-encode, so the resulting performance belongs to the combination of storage and response formats.
