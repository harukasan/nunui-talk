/*
 * says: finds the strings in Ruby code with Prism, for the server to rewrite
 * their kana for AquesTalk (server/src/aquestalk/code.ts).
 *
 *   says code.rb
 *
 * prints one JSON object with the byte ranges of the strings:
 *
 *   {"strings": [
 *     {"say": true, "start": 4, "end": 20, "keep": [[10, 14]], "escaped": false},
 *     {"say": false, "start": 30, "end": 36, "keep": [], "escaped": false}
 *   ]}
 *
 * A string with "say" true is the first argument of say(...) or say "...":
 * start and end span its text, and keep lists the #{...} inside it. The other
 * strings are the rest of the string literals, without their #{...}. escaped
 * is true when the source has an escape, so that the text differs from the
 * string. Prints {"error": true} when the code does not parse.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "prism.h"

typedef struct {
  const pm_parser_t *parser;
  /* The strings already printed as a part of a say string. */
  const pm_node_t **said;
  size_t said_count;
  size_t said_capacity;
  bool first;
} walk_t;

static long
offset(const walk_t *w, const uint8_t *p)
{
  return (long)(p - w->parser->start);
}

static bool
escaped(const pm_string_node_t *node)
{
  size_t length = (size_t)(node->content_loc.end - node->content_loc.start);
  return pm_string_length(&node->unescaped) != length ||
         memcmp(pm_string_source(&node->unescaped), node->content_loc.start, length) != 0;
}

static void
remember(walk_t *w, const pm_node_t *node)
{
  if (w->said_count == w->said_capacity) {
    w->said_capacity = w->said_capacity ? w->said_capacity * 2 : 16;
    w->said = realloc(w->said, w->said_capacity * sizeof(*w->said));
    if (!w->said) exit(1);
  }
  w->said[w->said_count++] = node;
}

static bool
was_said(const walk_t *w, const pm_node_t *node)
{
  for (size_t i = 0; i < w->said_count; i++) {
    if (w->said[i] == node) return true;
  }
  return false;
}

static void
begin_string(walk_t *w, bool say, long start, long end)
{
  printf("%s{\"say\": %s, \"start\": %ld, \"end\": %ld, \"keep\": [", w->first ? "" : ", ", say ? "true" : "false", start, end);
  w->first = false;
}

static void
print_say(walk_t *w, const pm_node_t *arg)
{
  if (PM_NODE_TYPE_P(arg, PM_STRING_NODE)) {
    const pm_string_node_t *s = (const pm_string_node_t *)arg;
    remember(w, arg);
    begin_string(w, true, offset(w, s->content_loc.start), offset(w, s->content_loc.end));
    printf("], \"escaped\": %s}", escaped(s) ? "true" : "false");
    return;
  }
  const pm_interpolated_string_node_t *s = (const pm_interpolated_string_node_t *)arg;
  const pm_node_list_t *parts = &s->parts;
  if (parts->size == 0) return;
  begin_string(w, true, offset(w, parts->nodes[0]->location.start), offset(w, parts->nodes[parts->size - 1]->location.end));
  bool any_escaped = false;
  bool first_keep = true;
  for (size_t i = 0; i < parts->size; i++) {
    const pm_node_t *part = parts->nodes[i];
    if (PM_NODE_TYPE_P(part, PM_STRING_NODE)) {
      remember(w, part);
      any_escaped = any_escaped || escaped((const pm_string_node_t *)part);
    } else {
      printf("%s[%ld, %ld]", first_keep ? "" : ", ", offset(w, part->location.start), offset(w, part->location.end));
      first_keep = false;
    }
  }
  printf("], \"escaped\": %s}", any_escaped ? "true" : "false");
}

static bool
is_say(const walk_t *w, const pm_call_node_t *call)
{
  if (call->receiver != NULL || call->arguments == NULL || call->arguments->arguments.size == 0) return false;
  pm_constant_t *name = pm_constant_pool_id_to_constant(&w->parser->constant_pool, call->name);
  return name->length == 3 && memcmp(name->start, "say", 3) == 0;
}

static bool
visit(const pm_node_t *node, void *data)
{
  walk_t *w = data;
  if (PM_NODE_TYPE_P(node, PM_CALL_NODE) && is_say(w, (const pm_call_node_t *)node)) {
    const pm_node_t *arg = ((const pm_call_node_t *)node)->arguments->arguments.nodes[0];
    /* A heredoc's text is not between the quotes of the call; Prism gives
       its range all the same. */
    if (PM_NODE_TYPE_P(arg, PM_STRING_NODE) || PM_NODE_TYPE_P(arg, PM_INTERPOLATED_STRING_NODE)) print_say(w, arg);
  } else if (PM_NODE_TYPE_P(node, PM_STRING_NODE) && !was_said(w, node)) {
    const pm_string_node_t *s = (const pm_string_node_t *)node;
    begin_string(w, false, offset(w, s->content_loc.start), offset(w, s->content_loc.end));
    printf("], \"escaped\": %s}", escaped(s) ? "true" : "false");
  }
  return true;
}

int
main(int argc, char **argv)
{
  if (argc != 2) {
    fprintf(stderr, "usage: says code.rb\n");
    return 2;
  }
  FILE *f = fopen(argv[1], "rb");
  if (!f) return 2;
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *source = malloc(size > 0 ? (size_t)size : 1);
  if (!source || fread(source, 1, (size_t)size, f) != (size_t)size) return 2;
  fclose(f);

  pm_parser_t parser;
  pm_parser_init(&parser, source, (size_t)size, NULL);
  pm_node_t *root = pm_parse(&parser);
  if (parser.error_list.size > 0) {
    printf("{\"error\": true}\n");
  } else {
    walk_t w = { .parser = &parser, .first = true };
    printf("{\"strings\": [");
    pm_visit_node(root, visit, &w);
    printf("]}\n");
    free(w.said);
  }
  pm_node_destroy(&parser, root);
  pm_parser_free(&parser);
  free(source);
  return 0;
}
