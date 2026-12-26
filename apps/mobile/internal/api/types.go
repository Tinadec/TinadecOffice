// Package api contains TinadecOffice mobile DTOs and REST/SSE clients mirroring
// TinadecGateway/src/companionOpenApi.ts and core workspace/session contracts.
package api

import "time"

// CompanionSummary mirrors CompanionSummary in companionOpenApi.ts.
type CompanionSummary struct {
	ID              string     `json:"id"`
	Name            string     `json:"name"`
	Tagline         *string    `json:"tagline"`
	Avatar          *string    `json:"avatar"`
	Status          string     `json:"status"` // active | archived | paused
	Role            string     `json:"role"`   // autonomous | session_partner
	RecruitmentMode string     `json:"recruitment_mode"`
	ModelPurpose    string     `json:"model_purpose"`
	Model           *string    `json:"model"`
	AutonomyEnabled bool       `json:"autonomy_enabled"`
	AutonomyPaused  bool       `json:"autonomy_paused"`
	Revision        int        `json:"revision"`
	MemoryCount     int        `json:"memory_count"`
	SkillCount      int        `json:"skill_count"`
	ConnectionCount int        `json:"connection_count"`
	LastActivityAt  *time.Time `json:"last_activity_at"`
	CurrentActivity string     `json:"current_activity"` // idle | thinking | paused
}

// CompanionAutonomy mirrors CompanionAutonomy.
type CompanionAutonomy struct {
	Enabled           bool `json:"enabled"`
	Paused            bool `json:"paused"`
	IntervalMinutes   int  `json:"interval_minutes"`
	DailyActionBudget int  `json:"daily_action_budget"`
}

// CompanionDetail mirrors CompanionDetail.
type CompanionDetail struct {
	CompanionSummary
	PersonaDocument *string           `json:"persona_document"`
	Autonomy        CompanionAutonomy `json:"autonomy"`
}

// CompanionMember mirrors CompanionMember.
type CompanionMember struct {
	MemberKind  string  `json:"member_kind"` // user | companion
	CompanionID *string `json:"companion_id"`
	DisplayName string  `json:"display_name"`
	Status      string  `json:"status"` // active | left
}

// CompanionTopicParticipant mirrors CompanionTopicParticipant.
type CompanionTopicParticipant struct {
	CompanionID string  `json:"companion_id"`
	Name        string  `json:"name"`
	Avatar      *string `json:"avatar"`
}

// CompanionTopicSummary mirrors CompanionTopicSummary.
type CompanionTopicSummary struct {
	TopicID               string                      `json:"topic_id"`
	ParentConversationID  *string                     `json:"parent_conversation_id"`
	RootMessageID         *string                     `json:"root_message_id"`
	TopicTitle            *string                     `json:"topic_title"`
	ReplyCount            int                         `json:"reply_count"`
	ParticipantCompanions []CompanionTopicParticipant `json:"participant_companions"`
	LastReplyPreview      *string                     `json:"last_reply_preview"`
	LastReplyAt           *time.Time                  `json:"last_reply_at"`
}

// CompanionConversation mirrors CompanionConversation.
type CompanionConversation struct {
	ID                    string                      `json:"id"`
	Kind                  string                      `json:"kind"`   // private | group | topic
	Origin                string                      `json:"origin"` // user | companion
	CanOpen               bool                        `json:"can_open"`
	Title                 *string                     `json:"title"`
	ParentConversationID  *string                     `json:"parent_conversation_id"`
	RootMessageID         *string                     `json:"root_message_id"`
	AutonomyPaused        bool                        `json:"autonomy_paused"`
	TurnBudget            int                         `json:"turn_budget"`
	CreatedAt             time.Time                   `json:"created_at"`
	LastMessageAt         *time.Time                  `json:"last_message_at"`
	LastMessagePreview    *string                     `json:"last_message_preview"`
	MessageCount          int                         `json:"message_count"`
	ReplyCount            int                         `json:"reply_count"`
	ParticipantCompanions []CompanionTopicParticipant `json:"participant_companions"`
	LastReplyPreview      *string                     `json:"last_reply_preview"`
	LastReplyAt           *time.Time                  `json:"last_reply_at"`
	Members               []CompanionMember           `json:"members"`
}

// CompanionRecruitmentEvent mirrors CompanionRecruitmentEvent.
type CompanionRecruitmentEvent struct {
	ID                string  `json:"id"`
	Kind              string  `json:"kind"`   // pull | recruit
	Status            string  `json:"status"` // applied | pending_approval | approved | rejected | undone
	ActorCompanionID  string  `json:"actor_companion_id"`
	ActorName         string  `json:"actor_name"`
	TargetCompanionID *string `json:"target_companion_id"`
	TargetName        string  `json:"target_name"`
	RoleSummary       *string `json:"role_summary"`
	Rationale         *string `json:"rationale"`
	ConversationID    string  `json:"conversation_id"`
	CanUndo           bool    `json:"can_undo"`
	Revision          int     `json:"revision"`
}

// CompanionMessage mirrors CompanionMessage.
type CompanionMessage struct {
	ID                 string                      `json:"id"`
	ConversationID     string                      `json:"conversation_id"`
	Seq                int64                       `json:"seq"`
	AuthorKind         string                      `json:"author_kind"` // user | companion | system
	AuthorCompanionID  *string                     `json:"author_companion_id"`
	AuthorName         string                      `json:"author_name"`
	Body               string                      `json:"body"`
	AddressedTo        []string                    `json:"addressed_to"`
	CreatedAt          time.Time                   `json:"created_at"`
	TopicID            *string                     `json:"topic_id"`
	TopicTitle         *string                     `json:"topic_title"`
	ReplyCount         int                         `json:"reply_count"`
	Topic              *CompanionTopicSummary      `json:"topic"`
	AlsoSentToMain     bool                        `json:"also_sent_to_main"`
	RecruitmentEvents  []CompanionRecruitmentEvent `json:"recruitment_events"`
}

// CompanionSendMessageResult mirrors CompanionSendMessageResult.
type CompanionSendMessageResult struct {
	Message   CompanionMessage `json:"message"`
	Duplicate bool             `json:"duplicate"`
}

// CompanionMandate mirrors CompanionMandate.
type CompanionMandate struct {
	ID          string    `json:"id"`
	CompanionID string    `json:"companion_id"`
	Action      string    `json:"action"` // create_group | invite | send_message
	Status      string    `json:"status"` // proposed | approved | denied
	Summary     *string   `json:"summary"`
	Revision    int       `json:"revision"`
	CreatedAt   time.Time `json:"created_at"`
}

// CompanionRecruitment mirrors CompanionRecruitment.
type CompanionRecruitment struct {
	ID                 string    `json:"id"`
	ProposerID         string    `json:"proposer_id"`
	Name               string    `json:"name"`
	Rationale          *string   `json:"rationale"`
	Status             string    `json:"status"` // proposed | approved | denied
	CreatedCompanionID *string   `json:"created_companion_id"`
	Revision           int       `json:"revision"`
	CreatedAt          time.Time `json:"created_at"`
}

// CompanionMemory mirrors CompanionMemory.
type CompanionMemory struct {
	ID          string    `json:"id"`
	CompanionID string    `json:"companion_id"`
	Content     string    `json:"content"`
	SourceKind  string    `json:"source_kind"`
	IndexStatus string    `json:"index_status"`
	Revision    int       `json:"revision"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// CompanionSkill mirrors CompanionSkill.
type CompanionSkill struct {
	ID          string  `json:"id"`
	CompanionID string  `json:"companion_id"`
	Name        string  `json:"name"`
	SourceKind  string  `json:"source_kind"`
	Enabled     bool    `json:"enabled"`
	Revision    int     `json:"revision"`
}

// CompanionSchedule mirrors CompanionSchedule.
type CompanionSchedule struct {
	ID             string     `json:"id"`
	CompanionID    string     `json:"companion_id"`
	Title          string     `json:"title"`
	Prompt         string     `json:"prompt"`
	CronExpression *string    `json:"cron_expression"`
	NextRunAt      *time.Time `json:"next_run_at"`
	LastRunAt      *time.Time `json:"last_run_at"`
	Enabled        bool       `json:"enabled"`
	Status         string     `json:"status"`
	Revision       int        `json:"revision"`
}

// CompanionPlan mirrors CompanionPlan.
type CompanionPlan struct {
	ID          string  `json:"id"`
	CompanionID string  `json:"companion_id"`
	Title       string  `json:"title"`
	Summary     *string `json:"summary"`
	Status      string  `json:"status"`
	Revision    int     `json:"revision"`
}

// CompanionTodo mirrors CompanionTodo.
type CompanionTodo struct {
	ID          string  `json:"id"`
	CompanionID string  `json:"companion_id"`
	Title       string  `json:"title"`
	Priority    string  `json:"priority"` // low | medium | high
	Status      string  `json:"status"`   // pending | in_progress | done | cancelled
	Revision    int     `json:"revision"`
}

// CompanionActivity mirrors CompanionActivity.
type CompanionActivity struct {
	ID                string    `json:"id"`
	Seq               int64     `json:"seq"`
	Kind              string    `json:"kind"`
	CompanionID       *string   `json:"companion_id"`
	CompanionName     *string   `json:"companion_name"`
	ConversationID    *string   `json:"conversation_id"`
	ConversationTitle *string   `json:"conversation_title"`
	Summary           *string   `json:"summary"`
	Detail            *string   `json:"detail"`
	CreatedAt         time.Time `json:"created_at"`
}

// ProjectSummary mirrors TinadecOffice Core /api/v1/projects workspace entries (incl. user-selected icon & color).
type ProjectSummary struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Icon  string `json:"icon,omitempty"`
	Color string `json:"color,omitempty"`
}

// AgentSession represents a workspace agent session exposed by Core /api/v1/sessions.
type AgentSession struct {
	ID              string     `json:"id"`
	Title           string     `json:"title"`
	ProjectID       *string    `json:"project_id"`
	ProjectName     string     `json:"project_name"`
	Status          string     `json:"status"` // running | waiting_approval | idle | completed | failed
	PendingApproval *string    `json:"pending_approval"`
	Model           string     `json:"model"`
	LastMessage     string     `json:"last_message"`
	UpdatedAt       *time.Time `json:"updated_at"`
}

// SessionMessage mirrors MessageDto returned by GET/POST /api/v1/sessions/:id/messages.
type SessionMessage struct {
	ID        string    `json:"id"`
	SessionID string    `json:"session_id,omitempty"`
	Role      string    `json:"role"` // user | assistant | system | tool
	Content   string    `json:"content"`
	Model     string    `json:"model,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// SessionApproval mirrors ApprovalDto returned by GET /api/v1/approvals?session_id=:id.
type SessionApproval struct {
	ID        string    `json:"id"`
	SessionID string    `json:"session_id"`
	ToolName  string    `json:"tool_name,omitempty"`
	Summary   string    `json:"summary"`
	Command   string    `json:"command,omitempty"`
	Status    string    `json:"status"` // pending | approved | rejected
	CreatedAt time.Time `json:"created_at"`
}

// UsageWindow mirrors a provider quota / token usage summary returned by host.
type UsageWindow struct {
	Provider      string  `json:"provider"`
	Label         string  `json:"label"`
	UsedTokens    int64   `json:"used_tokens"`
	LimitTokens   int64   `json:"limit_tokens"`
	PercentUsed   float64 `json:"percent_used"`
	ResetSummary  string  `json:"reset_summary"`
	ActiveSession int     `json:"active_sessions"`
}

// StringOr returns *s if non-nil and non-empty, else fallback.
func StringOr(s *string, fallback string) string {
	if s == nil || *s == "" {
		return fallback
	}
	return *s
}
