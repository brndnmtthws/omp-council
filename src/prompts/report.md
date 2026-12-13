# {{heading}}

**Problem:** {{problem}}

**Outcome:** {{outcomeLabel}} — {{reason}}

**Members:** {% for member in members sep ", " %}{{member.name}} ({{member.model}}){% endfor %}
{% if consensus %}

## Agreed solution — {{consensus.id}} v{{consensus.version}}: {{consensus.title}}

{{consensus.summary}}

### Solution

{{consensus.solution}}

### Evidence

{{consensus.evidence}}

### Tradeoffs

{{consensus.tradeoffs}}

### Implementation

{{consensus.implementation}}

## Verification

{% for v in verifications %}
- **{{v.name}}** confirmed: {{v.rationale}}{% if v.risks %} — residual risks: {{v.risks}}{% endif %}
{% endfor %}
{% if objections %}

## Objections and how they were resolved

{{objections}}
{% endif %}
{% else %}

## Proposals at interruption

{{proposals}}

## Unresolved disagreements

{{unresolved}}
{% endif %}

## Progress

- Debate rounds: {{progress.rounds}} · duration {{progress.duration}} · {{progress.tokens}} tokens · {{progress.cost}}
{% for u in usage %}
- {{u.name}}: {{u.tokens}} tokens · {{u.cost}}
{% endfor %}
{% if transcriptPath %}
- Full transcript: `{{transcriptPath}}`
{% endif %}
