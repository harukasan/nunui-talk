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
 * A string with "say" true is the first argument of say(...), say "..." or
 * self.say: start and end span its text, and keep lists the #{...} inside it.
 * The other strings are the rest of the string literals, without their
 * #{...}. escaped is true when the source is not the text of the string as it
 * is: an escape, or a heredoc, whose text runs up to its terminator. Strings
 * joined from literals ("あ" "い") are not one text in the source, so their
 * parts are other strings. Prints {"error": true} when the code does not
 * parse.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "prism.h"

typedef struct {
  const pm_parser_t *parser;
  bool first;
} walk_t;

static long
offset(const walk_t *w, const uint8_t *p)
{
  return (long)(p - w->parser->start);
}

static bool
heredoc(pm_location_t opening)
{
  return opening.start != NULL && opening.end - opening.start >= 2 && memcmp(opening.start, "<<", 2) == 0;
}

static bool
escaped(const pm_string_node_t *node)
{
  size_t length = (size_t)(node->content_loc.end - node->content_loc.start);
  return heredoc(node->opening_loc) || pm_string_length(&node->unescaped) != length ||
         memcmp(pm_string_source(&node->unescaped), node->content_loc.start, length) != 0;
}

static bool visit(const pm_node_t *node, void *data);

static void
begin_string(walk_t *w, bool say, long start, long end)
{
  printf("%s{\"say\": %s, \"start\": %ld, \"end\": %ld, \"keep\": [", w->first ? "" : ", ", say ? "true" : "false", start, end);
  w->first = false;
}

static void
print_string(walk_t *w, bool say, const pm_string_node_t *s)
{
  begin_string(w, say, offset(w, s->content_loc.start), offset(w, s->content_loc.end));
  printf("], \"escaped\": %s}", escaped(s) ? "true" : "false");
}

/* A string with #{...}, as one text between quotes. Strings joined from
   literals have no quotes of their own, and are walked as other strings. */
static bool
print_interpolated_say(walk_t *w, const pm_interpolated_string_node_t *s)
{
  const pm_node_list_t *parts = &s->parts;
  if (s->opening_loc.start == NULL || parts->size == 0) return false;
  begin_string(w, true, offset(w, parts->nodes[0]->location.start), offset(w, parts->nodes[parts->size - 1]->location.end));
  bool any_escaped = heredoc(s->opening_loc);
  bool first_keep = true;
  for (size_t i = 0; i < parts->size; i++) {
    const pm_node_t *part = parts->nodes[i];
    if (PM_NODE_TYPE_P(part, PM_STRING_NODE)) {
      any_escaped = any_escaped || escaped((const pm_string_node_t *)part);
    } else {
      printf("%s[%ld, %ld]", first_keep ? "" : ", ", offset(w, part->location.start), offset(w, part->location.end));
      first_keep = false;
    }
  }
  printf("], \"escaped\": %s}", any_escaped ? "true" : "false");
  /* The strings inside the #{...} are other strings. */
  for (size_t i = 0; i < parts->size; i++) {
    if (!PM_NODE_TYPE_P(parts->nodes[i], PM_STRING_NODE)) pm_visit_node(parts->nodes[i], visit, w);
  }
  return true;
}

static bool
is_say(const walk_t *w, const pm_call_node_t *call)
{
  if (call->receiver != NULL && !PM_NODE_TYPE_P(call->receiver, PM_SELF_NODE)) return false;
  if (call->arguments == NULL || call->arguments->arguments.size == 0) return false;
  pm_constant_t *name = pm_constant_pool_id_to_constant(&w->parser->constant_pool, call->name);
  return name->length == 3 && memcmp(name->start, "say", 3) == 0;
}

/* Walks the call itself when its first argument is a say string, so that the
   string is not printed again as another string. */
static bool
visit_say(walk_t *w, const pm_call_node_t *call)
{
  const pm_node_list_t *args = &call->arguments->arguments;
  const pm_node_t *arg = args->nodes[0];
  if (PM_NODE_TYPE_P(arg, PM_STRING_NODE)) {
    print_string(w, true, (const pm_string_node_t *)arg);
  } else if (!PM_NODE_TYPE_P(arg, PM_INTERPOLATED_STRING_NODE) ||
             !print_interpolated_say(w, (const pm_interpolated_string_node_t *)arg)) {
    return true;
  }
  if (call->receiver) pm_visit_node(call->receiver, visit, w);
  for (size_t i = 1; i < args->size; i++) pm_visit_node(args->nodes[i], visit, w);
  if (call->block) pm_visit_node(call->block, visit, w);
  return false;
}

static bool
visit(const pm_node_t *node, void *data)
{
  walk_t *w = data;
  if (PM_NODE_TYPE_P(node, PM_CALL_NODE) && is_say(w, (const pm_call_node_t *)node)) {
    return visit_say(w, (const pm_call_node_t *)node);
  }
  if (PM_NODE_TYPE_P(node, PM_STRING_NODE)) print_string(w, false, (const pm_string_node_t *)node);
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
  }
  pm_node_destroy(&parser, root);
  pm_parser_free(&parser);
  free(source);
  return 0;
}
