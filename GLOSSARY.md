# Not on my Feed

Readers control which posts they see through a policy evaluated by a decision
model. A threshold determines whether the model's decision means a post should
be flagged or kept.

## Language

**Feed**:
A stream of posts that can be filtered according to a policy. Reddit and X are
the current feeds.
_Avoid_: Platform, site when referring to this concept; Twitter when naming X.

**Post**:
A piece of content from a feed that can be evaluated against a policy.
_Avoid_: Tweet as a general term across feeds.

**Captured post data**:
The text and context from a post available to the decision model. It is not
necessarily the complete post.
_Avoid_: Full post, post content when completeness is implied.

**Opened post**:
A post being viewed directly rather than encountered among other posts.
It is exempt from filtering.
_Avoid_: Whitelisted post, always-kept post.

**Decision model**:
A model that evaluates a post against a policy and returns a decision. Jev is
an example, not the name for all decision models.
_Avoid_: Jev when referring to decision models in general.

**Policy**:
The user's instructions about what should be flagged and what should be kept.
_Avoid_: Prompt, ruleset, preferences when naming the policy.

**Decision**:
The output of a decision model: a probability that a post should be flagged
under the policy. It is not itself a flagged or kept outcome.
_Avoid_: Verdict, classification when referring to this output.

**Threshold**:
The flag probability a decision must strictly exceed for a post to be flagged.
A higher threshold requires stronger support for flagging; equality means kept.
_Avoid_: Certainty, accuracy.

**Outcome**:
Flagged or Kept, determined by comparing a decision with the threshold.
_Avoid_: Decision, model output when referring to the outcome.

**Flagged**:
The outcome meaning a post should be hidden because its decision exceeds the
threshold. It does not mean the original post is deleted.
_Avoid_: Deleted, blocked.

**Kept**:
The outcome meaning a post should remain visible because its decision does not
exceed the threshold. A post left visible without a decision is not a kept outcome.
_Avoid_: Approved, safe, unclassified.

**Review history**:
Recent recorded decisions and outcomes, together with the policies used.
It includes both flagged and kept posts.
_Avoid_: Flag history, removal log.

**Decision cache**:
Saved decisions that can be reused without another decision-model request.
_Avoid_: Classification cache, post cache.
